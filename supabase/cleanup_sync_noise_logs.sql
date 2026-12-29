-- =====================================================================
-- MC Daily Follow Up: remove routine "download/connect" messages from Audit Logs
-- Run in: Supabase Dashboard -> SQL Editor. Optional, one-time.
--
-- These rows were written every time someone opened the app (tag SUPABASE).
-- The app no longer writes them (Day 1 fix). Real actions are NOT touched:
-- case sync, deposits, edits, deletes, logins etc. all stay.
-- Deleting audit log rows cannot be undone: run STEP 1 first and check the numbers.
-- =====================================================================

-- STEP 1: preview (deletes nothing)
select msg_group, count(*) as rows_to_delete
from (
  select case
    when msg like 'กำลังดาวน์โหลดฐานข้อมูล MC จากคลาวด์%'   then 'กำลังดาวน์โหลดฐานข้อมูล...'
    when msg like 'ดาวน์โหลดรายชื่อเจ้าหน้าที่ MC สำเร็จ%'   then 'ดาวน์โหลดรายชื่อเจ้าหน้าที่สำเร็จ'
    when msg like 'ดาวน์โหลดข้อมูลลูกค้าของ MC สำเร็จ%'     then 'ดาวน์โหลดข้อมูลลูกค้าสำเร็จ'
    when msg like 'เชื่อมต่อฐานข้อมูล Supabase Cloud เรียบร้อย%' then 'เชื่อมต่อฐานข้อมูลเรียบร้อย'
    when msg like 'ดาวน์โหลดช่องทางการตลาดสำเร็จ%'          then 'ดาวน์โหลดช่องทางการตลาดสำเร็จ'
  end as msg_group
  from public.mc_logs
  where tag = 'SUPABASE'
) t
where msg_group is not null
group by msg_group
order by rows_to_delete desc;

-- STEP 2: delete (select the lines below and Run after checking STEP 1)
-- delete from public.mc_logs
-- where tag = 'SUPABASE'
--   and (
--        msg like 'กำลังดาวน์โหลดฐานข้อมูล MC จากคลาวด์%'
--     or msg like 'ดาวน์โหลดรายชื่อเจ้าหน้าที่ MC สำเร็จ%'
--     or msg like 'ดาวน์โหลดข้อมูลลูกค้าของ MC สำเร็จ%'
--     or msg like 'เชื่อมต่อฐานข้อมูล Supabase Cloud เรียบร้อย%'
--     or msg like 'ดาวน์โหลดช่องทางการตลาดสำเร็จ%'
--   );
