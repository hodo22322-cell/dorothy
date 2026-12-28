-- ============================================================
-- 도로시떡집 공식몰 v52 — Supabase SQL Editor에서 1회 실행 (Run)
--
-- 포함 내용
--  1) site_settings 테이블 + ON AIR 라이브 스위치 공유 RPC
--     · public_v52_bundle()      — 손님: 라이브 설정 + 마스킹된 최근 주문 + 판매 TOP 집계 (한 번에)
--     · admin_set_live_setting() — 사장님(admin.html): ON/OFF·URL·공지 저장 (기존 PIN 검증 재사용)
--  2) 실시간 최근 주문 알림 띠 — 개인정보 마스킹된 필드만 반환 (실명·전화·상세주소 절대 미포함)
--  3) 실시간 판매 TOP 3 — 입금확인·발송완료 주문의 상품 id·수량·주문건수만 반환
--
-- ※ 단골 스탬프는 기존 lookup_orders RPC로 이 SQL 없이도 바로 동작합니다.
-- ※ 이 SQL을 실행하지 않아도 공식몰은 깨지지 않고,
--    - ON AIR 배너는 관리자 화면을 연 기기(로컬 저장)에만 표시
--    - 최근 주문 띠는 숨김, 실시간 판매 TOP 3는 가짜 숫자 없이 "사장님 추천 픽" 라벨로 표시됩니다.
-- ============================================================

-- 0) 내부 도우미: 테스트 주문 판별
--    (그동안 테스트로 확인된 주문 번호 / 메모에 '테스트'가 들어간 주문)
create or replace function public.v52_is_test_order(p_order_no text, p_memo text)
returns boolean
language sql
immutable
as $$
  select
    coalesce(p_order_no, '') ilike 'DR-TEST-%'
    or coalesce(p_order_no, '') in (
      'DR-261224-LURG', 'DR-261224-N782', 'DR-261224-4FD4', 'DR-261224-DYNC',
      'DR-261224-KHQ8', 'DR-261226-KK9V', 'DR-261227-NDMA'
    )
    or coalesce(p_memo, '') ilike '%테스트%';
$$;

-- 0-2) 내부 도우미: 이름 마스킹 (김민수 → 김*수, 이민 → 이*, 한 → 한**)
create or replace function public.v52_mask_name(p_name text)
returns text
language sql
immutable
as $$
  select case
    when p_name is null or length(btrim(p_name)) = 0 then '고객'
    when length(btrim(p_name)) = 1 then btrim(p_name) || '**'
    when length(btrim(p_name)) = 2 then left(btrim(p_name), 1) || '*'
    else left(btrim(p_name), 1) || '*' || right(btrim(p_name), 1)
  end;
$$;

-- 0-3) 내부 도우미: 지역 마스킹 (주소 → 시/도 + 시·군·구만)
create or replace function public.v52_mask_region(p_address text)
returns text
language plpgsql
immutable
as $$
declare
  a text;
  t1 text;
  t2 text;
  s1 text;
begin
  a := regexp_replace(coalesce(p_address, ''), '^\s*\[\d{5}\]\s*', '');
  a := btrim(a);
  if a = '' then return ''; end if;
  t1 := split_part(a, ' ', 1);
  t2 := split_part(a, ' ', 2);
  s1 := case t1
    when '서울특별시' then '서울'
    when '부산광역시' then '부산'
    when '대구광역시' then '대구'
    when '인천광역시' then '인천'
    when '광주광역시' then '광주'
    when '대전광역시' then '대전'
    when '울산광역시' then '울산'
    when '세종특별자치시' then '세종'
    when '경기도' then '경기'
    when '강원특별자치도' then '강원'
    when '강원도' then '강원'
    when '충청북도' then '충북'
    when '충청남도' then '충남'
    when '전북특별자치도' then '전북'
    when '전라북도' then '전북'
    when '전라남도' then '전남'
    when '경상북도' then '경북'
    when '경상남도' then '경남'
    when '제주특별자치도' then '제주'
    when '제주도' then '제주'
    else t1
  end;
  if t2 ~ '[시군구]$' and length(t2) <= 6 then
    return s1 || ' ' || t2;
  end if;
  return s1;
end;
$$;

-- 1) site_settings — ON AIR 라이브 설정 공유 저장소
create table if not exists public.site_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.site_settings enable row level security;
revoke all on table public.site_settings from anon, authenticated;

-- 2) 손님용 통합 조회 RPC (공개 키로 호출, SECURITY DEFINER)
create or replace function public.public_v52_bundle(
  p_recent int default 6,
  p_top int default 5
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'live', coalesce((
      select jsonb_build_object(
        'on_air', coalesce((value->>'on_air')::boolean, false),
        'url', coalesce(value->>'url', ''),
        'notice', coalesce(value->>'notice', ''),
        'updated_at', updated_at
      )
      from public.site_settings
      where key = 'live'
    ), jsonb_build_object('on_air', false, 'url', '', 'notice', '', 'updated_at', null)),

    'recent', coalesce((
      select jsonb_agg(x order by created_at desc)
      from (
        select jsonb_build_object(
          'masked_region', public.v52_mask_region(o.address),
          'masked_name', public.v52_mask_name(o.customer_name),
          'item_summary', coalesce((
            select left(coalesce(i->>'name', ''), 40)
            from jsonb_array_elements(
              case when jsonb_typeof(o.items::jsonb) = 'array' then o.items::jsonb else '[]'::jsonb end
            ) i
            limit 1
          ), '떡'),
          'created_at', o.created_at
        ) as x,
        o.created_at as created_at
        from public.orders o
        where coalesce(o.status, '') <> '취소'
          and not public.v52_is_test_order(o.order_no, o.memo)
        order by o.created_at desc
        limit greatest(1, least(coalesce(p_recent, 6), 20))
      ) s
    ), '[]'::jsonb),

    'top', coalesce((
      select jsonb_agg(y order by qty desc, order_count desc, product_id asc)
      from (
        select jsonb_build_object(
          'product_id', a.product_id,
          'qty', a.qty,
          'order_count', a.order_count,
          'paid_orders', (
            select count(*)::bigint
            from public.orders o2
            where o2.status in ('입금확인', '발송완료')
              and not public.v52_is_test_order(o2.order_no, o2.memo)
          )
        ) as y,
        a.qty, a.order_count, a.product_id
        from (
          select l.product_id,
                 sum(l.qty)::bigint as qty,
                 count(distinct l.order_id)::bigint as order_count
          from (
            select o.id as order_id,
                   coalesce(i->>'id', '') as product_id,
                   greatest(coalesce(nullif(i->>'qty', '')::int, 1), 1) as qty
            from public.orders o
            cross join lateral jsonb_array_elements(
              case when jsonb_typeof(o.items::jsonb) = 'array' then o.items::jsonb else '[]'::jsonb end
            ) i
            where o.status in ('입금확인', '발송완료')
              and not public.v52_is_test_order(o.order_no, o.memo)
          ) l
          where l.product_id <> ''
          group by l.product_id
          order by sum(l.qty) desc, count(distinct l.order_id) desc, l.product_id asc
          limit greatest(1, least(coalesce(p_top, 5), 20))
        ) a
      ) t
    ), '[]'::jsonb)
  );
$$;

-- 3) 관리자용: ON AIR 라이브 설정 저장 (기존 admin_list_orders 로 PIN 검증 → 틀리면 INVALID_PIN)
create or replace function public.admin_set_live_setting(
  p_pin text,
  p_on_air boolean,
  p_url text,
  p_notice text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform 1 from public.admin_list_orders(p_pin) limit 1;

  insert into public.site_settings(key, value, updated_at)
  values ('live', jsonb_build_object(
    'on_air', coalesce(p_on_air, false),
    'url', left(coalesce(btrim(p_url), ''), 300),
    'notice', left(coalesce(btrim(p_notice), ''), 120)
  ), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();

  return true;
end;
$$;

-- 4) 권한: RPC 2개만 공개(anon) 실행 허용, 내부 도우미 함수는 닫아 둠
revoke all on function public.v52_is_test_order(text, text) from public, anon, authenticated;
revoke all on function public.v52_mask_name(text) from public, anon, authenticated;
revoke all on function public.v52_mask_region(text) from public, anon, authenticated;
revoke all on function public.public_v52_bundle(int, int) from public;
grant execute on function public.public_v52_bundle(int, int) to anon, authenticated;
revoke all on function public.admin_set_live_setting(text, boolean, text, text) from public;
grant execute on function public.admin_set_live_setting(text, boolean, text, text) to anon, authenticated;

-- 5) 확인용 (실행 후 결과 창에 미리보기 한 줄이 나와요)
select public.public_v52_bundle(3, 3) as v52_preview;
