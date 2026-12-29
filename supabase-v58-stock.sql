-- ============================================================
-- 도로시떡집 공식몰 v58 — Supabase SQL Editor에서 1회 실행 (Run)
--
-- 포함 내용
--  · public.get_sold_counts(p_since timestamptz) : 공개(anon) 집계 RPC
--      → { "pistachio": 3, "tteokbokki": 2, ... } 처럼 상품 id별 '판매 수량'만 반환
--      → 주문자 이름·전화·주소 등 개인정보(PII)는 절대 반환하지 않음
--      → 취소(status='취소')·테스트 주문·기준 시각(p_since) 이전 주문은 제외
--      → 주문 상품(items) + 증정(gifts, 예: "피스타치오 크림떡 1팩") 합산
--         ※ 증정 3종 매핑: 피스타치오 크림떡→pistachio, 1965 떡볶이→tteokbokki, 한입방울떡→bangul
--         ※ 한입방울떡(bangul)은 1차 발주 11종(재고 추적) 밖이라 사이트 재고 표시에는 쓰이지 않음
--
-- ※ 이 SQL을 실행하지 않아도 공식몰은 깨지지 않고,
--    BASE_STOCK(2026-12-29 1차 발주 11종 153팩) 정적 수량 기준으로 동작합니다.
--    (index.html 은 RPC 404/오류 시 자동으로 정적 재고 폴백)
-- ※ 기본 기준 시각은 2026-12-29 00:00(KST) = 2026-12-28 15:00 UTC.
--    그래서 12/24~27 에 만들어진 기존 테스트 주문은 수량에서 빠진다.
-- ============================================================

-- 0) 내부 도우미: 테스트 주문 판별 (v52와 같은 규칙 · v52 미적용 DB에서도 독립 동작)
create or replace function public.v58_is_test_order(p_order_no text, p_memo text)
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

-- 1) 판매 수량 집계 RPC (SECURITY DEFINER · anon 실행 허용 · PII 미반환)
create or replace function public.get_sold_counts(
  p_since timestamptz default '2026-12-29T00:00:00+09:00'::timestamptz
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  with since_at as (
    select coalesce(p_since, '2026-12-29T00:00:00+09:00'::timestamptz) as ts
  ),
  valid_orders as (
    select o.id, o.items, o.gifts
    from public.orders o, since_at s
    where coalesce(o.status, '') <> '취소'
      and o.created_at >= s.ts
      and not public.v58_is_test_order(o.order_no, o.memo)
  ),
  item_rows as (
    select coalesce(i->>'id', '') as product_id,
           greatest(coalesce(nullif(i->>'qty', '')::int, 1), 1) as qty
    from valid_orders v
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(v.items::jsonb) = 'array' then v.items::jsonb else '[]'::jsonb end
    ) i
  ),
  gift_rows as (
    select case
             when g.name like '피스타치오 크림떡%' then 'pistachio'
             when g.name like '1965 떡볶이%' then 'tteokbokki'
             when g.name like '한입방울떡%' then 'bangul'
             else '' end as product_id,
           g.qty
    from (
      select btrim(regexp_replace(gs.val, '\s+\d+팩$', '')) as name,
             greatest(coalesce(nullif(substring(gs.val from '(\d+)팩$'), '')::int, 1), 1) as qty
      from valid_orders v
      cross join lateral jsonb_array_elements_text(
        case when jsonb_typeof(to_jsonb(v.gifts)) = 'array' then to_jsonb(v.gifts) else '[]'::jsonb end
      ) as gs(val)
    ) g
  ),
  all_rows as (
    select product_id, qty from item_rows where product_id <> ''
    union all
    select product_id, qty from gift_rows where product_id <> ''
  )
  select coalesce(jsonb_object_agg(product_id, total_qty order by product_id), '{}'::jsonb)
  from (
    select product_id, sum(qty)::bigint as total_qty
    from all_rows
    group by product_id
  ) t;
$$;

-- 2) 권한: 공개(anon) 실행 허용 · 내부 도우미는 닫아 둠
revoke all on function public.v58_is_test_order(text, text) from public, anon, authenticated;
revoke all on function public.get_sold_counts(timestamptz) from public;
grant execute on function public.get_sold_counts(timestamptz) to anon, authenticated;

-- 3) 확인용 미리보기 (실행 직후 결과 창에 수량 map 한 줄이 나와요)
select public.get_sold_counts('2026-12-29T00:00:00+09:00'::timestamptz) as v58_sold_preview;
