-- pg_cron keeps a row for every run forever. send-apns runs every minute and
-- poll-new-marks every five, so by December 2026 cron.job_run_details held
-- 255 000 rows (288 MB) and pushed the database past the plan's 500 MB.
-- Keep a week of history, which is plenty for checking the jobs, and clean
-- it up every night.

delete from cron.job_run_details
where end_time < now() - interval '7 days';

do $$
begin
  if exists (select 1 from cron.job where jobname = 'gradey-clean-cron-history') then
    perform cron.unschedule('gradey-clean-cron-history');
  end if;
end
$$;

select cron.schedule(
  'gradey-clean-cron-history',
  '23 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$
);

-- The space only comes back after VACUUM FULL, which can't run inside a
-- migration's transaction. Run it once by hand after applying this:
--   vacuum full cron.job_run_details;
--   vacuum full net._http_response;
