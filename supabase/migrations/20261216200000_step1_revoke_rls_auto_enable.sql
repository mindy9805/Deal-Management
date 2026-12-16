-- 步驟 1（1-v 安全檢查）：收回 rls_auto_enable() 的執行權限
-- 規則：PERM-02、TECH-03；A-030 安全檢查第 4 項，Q-050-2 選 A（2026-12-16）
--
-- 這個函式是 Supabase 建專案時「自動開啟列級權限」選項建的，替 public 的新表打開列級權限；只有雲端有，本機沒有。
-- 建的時候預設任何人都能執行，這裡收回。函式內容和事件觸發器 ensure_rls 都不動，新表照樣會自動打開列級權限。
-- 我們的 migration 仍然要自己替每張表開列級權限，不靠它。
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is null then
    return; -- 本機沒有這個函式
  end if;
  revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  -- 沒有真的收回就讓部署失敗，不要默默過去
  if has_function_privilege('anon', 'public.rls_auto_enable()', 'execute')
     or has_function_privilege('authenticated', 'public.rls_auto_enable()', 'execute') then
    raise exception 'rls_auto_enable() 的執行權限沒有收回成功';
  end if;
end $$;
