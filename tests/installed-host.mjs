export async function prepareHost(ctx, moduleOf, cwd) {
  for (const name of ['dsh-session-data-persisted', 'dsh-session-store', 'dsh-session-projection', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent', 'dsh-fs-local']) {
    const mod = await moduleOf(`@deepseek-ai/${name}`);
    await ctx.plugin(mod.default ?? mod, {}).await();
  }
  const {NativeToolRegistry} = await moduleOf('@deepseek-ai/dsh-tools/pipeline');
  ctx.tools.setRoot(new NativeToolRegistry());
  await ctx.plugin((await moduleOf('@deepseek-ai/dsh-working-directory')).default, { defaultDirectory: cwd }).await();
  await ctx.plugin((await moduleOf('@deepseek-ai/dsh-skill')).default, {}).await();
  await ctx.plugin(await moduleOf('@deepseek-ai/dsh-tool-skill'), {}).await();
  ctx.provide('approval', { async request() { return 'rejected'; } });
  ctx.provide('permissionPresets', { current() { return 'read-only'; } });
  const {ArraySessionData} = await moduleOf('@deepseek-ai/dsh-session-data');
  const {buildSessionHeader} = await moduleOf('@deepseek-ai/dsh-session');
  const header = buildSessionHeader('ue427-host-integration', {cwd});
  const session = ctx.sessions.prepare(new ArraySessionData({header, events: [], inheritedEventCount: 0}, ctx.sessionData), {mode: 'create'});
  return session
}
