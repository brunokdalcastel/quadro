// Quadro daemon entry point. Run with: node --disable-warning=ExperimentalWarning out/daemon/index.mjs
import { pruneOrphans } from './git/worktrees.js';
import { TurnSnapshots } from './git/changes.js';
import { CodexHarness } from './harnesses/codex/codexHarness.js';
import { UsageService } from './usage/usageService.js';
import { SlashCommandService } from './agents/slashCommands.js';
import { APP_VERSION } from '../shared/version.js';
import { dataDir, dbPath, logsDir } from './config/paths.js';
import { createLogger } from './log.js';
import { EXIT_ALREADY_RUNNING, isDaemonRunning, readDaemonInfo, removeDaemonInfo, writeDaemonInfo } from './lifecycle/lock.js';
import { loadOrCreateToken } from './security/token.js';
import { createHttpServer, listenLoopback } from './server/http.js';
import { RpcRouter } from './server/rpc.js';
import { attachWebSocket } from './server/ws.js';
import { openDb } from './store/db.js';
import { createStore } from './store/index.js';
import { PtyManager } from './pty/ptyManager.js';
import { registerHandlers } from './handlers.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentManager } from './agents/agentManager.js';
import { PaneTokens } from './control/paneTokens.js';
import { createControlHandler } from './control/controlRoutes.js';
import { CoordinatorTools } from './orchestration/coordinatorTools.js';
import { LeadEvents } from './orchestration/leadEvents.js';
import { Orchestrator } from './orchestration/orchestrator.js';
import { WaitRegistry } from './orchestration/waits.js';
import { TeamLimitGuard } from './orchestration/teamLimits.js';
import { Charters, readCharter } from './orchestration/charters.js';
import { HandoffTracker } from './orchestration/handoffTracker.js';
import { TeamDone } from './receipts/teamDone.js';
import { TaskTokens } from './usage/taskTokens.js';
import { ProjectMemoryService } from './memory/projectMemory.js';
import { TeamReviews } from './orchestration/teamReview.js';
import { SecretGate } from './rules/secretGate.js';
import { RetryCap } from './orchestration/retryCap.js';
import { GuardMonitor } from './rules/guardMonitor.js';
import { TurnFlagger, TurnFlags } from './rules/flagTurn.js';
import { CommandLog } from './receipts/commandLog.js';
import { Receipts } from './receipts/receipts.js';
import { AbsenceWatch } from './receipts/absence.js';
import { RulesService } from './rules/rulesStore.js';
import { ResumeTracker } from './agents/resume.js';
import { paneEventData, ProjectEventRecorder, tryRecordProjectEvent } from './store/projectEvents.js';
import { ConnectorHub } from './connectors/hub.js';
import { ConnectorService } from './connectors/service.js';
import { ConnectorAdmin, registerConnectorRpc } from './connectors/rpc.js';
import { createRegistryClient } from './connectors/registry.js';
import { createVault } from './connectors/vault.js';
import { SearchIndexer } from './store/searchIndexer.js';
import { PaneSchema } from '../shared/types.js';

async function main(): Promise<void> {
  dataDir(); // creates the directory tree
  const log = createLogger(logsDir());

  // 1. single instance
  if (await isDaemonRunning(await readDaemonInfo())) {
    console.error('quadro-daemon: already running');
    process.exit(EXIT_ALREADY_RUNNING);
  }

  // 2. token, db
  const token = await loadOrCreateToken();
  const db = openDb(dbPath());
  const store = createStore(db, log);

  // 3. server
  const startedAt = Date.now();
  const router = new RpcRouter(log);
  const tokens = new PaneTokens();
  let port = 0;
  const snapshots = new TurnSnapshots();
  // The rules service needs the store only; the agents ask it for the protected paths when they start.
  let rulesRef: RulesService | undefined;
  // The charters need the agents to deliver updates; the agents ask them to decorate a lead's messages.
  let chartersRef: Charters | undefined;
  const agents = new AgentManager({
    store,
    router,
    log,
    tokens,
    getUrl: () => `http://127.0.0.1:${port}`,
    protectedFor: (paneId) => rulesRef?.forPane(paneId).protected ?? [],
    decorateSend: (paneId, text) => chartersRef?.decorate(paneId, text) ?? text,
    mcpEntry: process.env['QUADRO_MCP_ENTRY'] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'index.mjs'),
    // Snapshot of the shared folder at the start of each turn ("Mudanças" tab); isolated agents diff their worktree.
    beforeSend: async (paneId) => {
      const pane = store.panes.get(paneId);
      if (pane?.kind !== 'agent' || pane.config.worktree) return;
      const project = store.projects.get(pane.projectId);
      if (project) await snapshots.begin(paneId, project.path);
    },
  });
  const pty = new PtyManager(
    {
      onOutput: (paneId, data) => router.broadcast('term.output', { paneId, data }),
      onExit: (paneId, code) => router.broadcast('term.exit', { paneId, code }),
    },
    log,
  );

  const usage = new UsageService({
    store,
    router,
    log,
    readCodex: () => new CodexHarness({ log, exeSetting: store.settings.get<string>('agent.codex.path') }).readRateLimits(),
  });
  const waits = new WaitRegistry((id) => ['starting', 'working', 'awaiting_approval'].includes(agents.state(id).status));
  // Team quota limits (B3). Its callbacks reach objects created right below.
  const guard: TeamLimitGuard = new TeamLimitGuard({
    store,
    router,
    agents,
    usage,
    log,
    report: (pane, ev) => leadEvents.report(pane, ev),
    onRelease: (team) => {
      if (team.config.role === 'coordinator') leadEvents.wake(team.projectId);
      else coordinatorTools.flushLater(team.id);
    },
    onDeliver: (pane) => waits.markSent(pane.id),
    extendBudget: (id) => taskTokens.extend(id),
  });
  // Rules in three layers (default, project file, team adjustment) and the correction cap per worker (0.8).
  const rules = new RulesService({ store, router, log });
  rulesRef = rules;
  const retries = new RetryCap({ store, router, log, rulesFor: (id) => rules.forPane(id) });
  const guardMonitor = new GuardMonitor({ store, router, agents, log, groupsFor: (id) => rules.forPane(id).protected });
  const turnFlags = new TurnFlags();
  const turnFlagger = new TurnFlagger({ store, agents, log, flags: turnFlags, snapshotFor: (id) => snapshots.get(id) });
  const commandLog = new CommandLog({ store, testCommandsFor: (id) => rules.forPane(id).testCommands });
  const teamDone = new TeamDone({ store, router, log });
  const receipts = new Receipts({ store, agents, log, commands: commandLog, flags: turnFlags, charterOf: (id) => readCharter(store, id, log), done: teamDone });
  const absence = new AbsenceWatch({ store, router, log, cfgFor: (id) => rules.forPane(id).alarms });
  const secrets = new SecretGate({ store, router, log });
  const charters = new Charters({ store, router, agents, log, secrets });
  chartersRef = charters;
  agents.onEvent((paneId, e) => charters.onAgentEvent(paneId, e));
  const handoffs = new HandoffTracker({ store, router, log });
  agents.onEvent((paneId, e) => handoffs.onAgentEvent(paneId, e));
  // Tokens per team task and its budget (0.10, G6).
  const taskTokens = new TaskTokens({ store, router, log, charterOf: (id) => charters.get(id), hold: (id, label) => guard.holdBudget(id, label), notice: (id, text) => agents.notice(id, text) });
  agents.onEvent((paneId, e) => taskTokens.onAgentEvent(paneId, e));
  // Project memory (0.10, G5): facts and the decision log, shared by the leads and the coordinator.
  const memory = new ProjectMemoryService({ store, router, log, assertNoSecret: (id, texts) => orchestrator.assertNoSecret(id, texts) });
  // Periodic review of teams with a charter (0.10, G8).
  const reviews = new TeamReviews({
    store,
    router,
    log,
    charterOf: (id) => charters.get(id),
    criteria: teamDone,
    notice: (id, text) => agents.notice(id, text),
    decide: (id, text) => {
      const lead = store.panes.get(id);
      if (lead?.kind === 'agent') memory.decide(lead, text, 'revisão do time');
    },
  });
  const orchestrator = new Orchestrator({ store, router, pty, agents, waits, log, guard, retries, commands: commandLog, flags: turnFlags, charterOf: (id) => charters.get(id), secrets, criteriaNow: (id) => receipts.criteriaNow(id), memory });
  const coordinatorTools = new CoordinatorTools({ store, router, agents, orchestrator, log, guard, memory });
  const leadEvents = new LeadEvents({ store, agents, log, isHeld: (id) => guard.isHeld(id) });
  // Connectors (0.11): MCP servers started on first use, secrets from the DPAPI vault.
  const connectorVault = createVault(log);
  const connectorHub = new ConnectorHub({
    repo: store.connectors,
    vault: connectorVault,
    log,
    onState: (states) => router.broadcast('connectors.state', states),
    events: (e) => {
      if (e.projectId === undefined) return; // the settings "Testar" button belongs to no project
      const data = e.kind === 'connector.started' ? { name: e.name, ms: e.ms } : { name: e.name, reason: e.reason };
      tryRecordProjectEvent(store, log, e.projectId, e.paneId, e.kind, data);
    },
  });
  const connectorRegistry = createRegistryClient();
  const connectorService = new ConnectorService({
    repo: store.connectors,
    panes: store.panes,
    projects: store.projects,
    hub: connectorHub,
    askUser: (paneId, title, detail, actions) => agents.askUser(paneId, title, detail, actions),
    record: (projectId, paneId, data) => tryRecordProjectEvent(store, log, projectId, paneId, 'connector.call', data),
    log,
    registry: connectorRegistry,
  });
  registerConnectorRpc(
    router,
    new ConnectorAdmin({ repo: store.connectors, hub: connectorHub, vault: connectorVault, projects: store.projects, log, registry: connectorRegistry, changed: (id) => router.broadcast('connectors.changed', id !== undefined ? { id } : {}) }),
  );
  usage.onUpdate(() => guard.evaluateAll());
  const http = createHttpServer({
    token,
    log,
    startedAt,
    resolvePaneToken: (t) => tokens.resolve(t),
    control: createControlHandler({ agents, log, orchestrator, coordinatorTools, connectors: connectorService }),
  });
  const ws = attachWebSocket(http, { token, router, log });

  let shuttingDown = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutting down', { reason });
    await ws.close();
    await new Promise<void>((r) => http.close(() => r()));
    usage.stop();
    guard.dispose();
    reviews.dispose();
    guardMonitor.dispose();
    absence.stop();
    indexer.stop();
    leadEvents.dispose(); // leads exiting now must not wake the coordinator
    await agents.stopAll();
    await connectorHub.stopAll();
    await pty.closeAll();
    db.close();
    await removeDaemonInfo();
    process.exit(0);
  };

  // Project event log (timeline) and the search index backfill (0.7).
  const recorder = new ProjectEventRecorder({ store, log });
  store.events.onAppend((event) => router.broadcast('events.appended', { projectId: event.projectId, event }));
  agents.onEvent((paneId, e) => recorder.onAgentEvent(paneId, e));
  router.tap((topic, data) => {
    if (topic !== 'pane.created') return;
    const pane = PaneSchema.safeParse(data);
    if (!pane.success) return;
    recorder.recordPane(pane.data, 'pane.created', paneEventData(pane.data));
    if (pane.data.kind === 'agent' && pane.data.config.role === 'master') rules.ensureDraft(pane.data.projectId);
  });
  const indexer = new SearchIndexer(db, store.settings);
  agents.onEvent((paneId, e) => usage.ingest(paneId, e));
  // The command log must see a turn's events before the receipt of that turn is built.
  agents.onEvent((paneId, e, seq) => commandLog.ingest(paneId, e, seq));
  agents.onEvent((paneId, e) => receipts.ingest(paneId, e));
  agents.onEvent((paneId, e) => absence.ingest(paneId, e));
  const slashCommands = new SlashCommandService({ store, router, log });
  agents.onEvent((paneId, e) => slashCommands.ingest(paneId, e));
  agents.onEvent((paneId, e) => {
    if (e.type === 'turn.end' || (e.type === 'status' && e.status === 'exited')) {
      // The flag check keeps the turn's snapshot before the next turn can replace it; it runs in the background.
      if (e.type === 'turn.end') void turnFlagger.onTurnEnd(paneId);
      snapshots.end(paneId);
      router.broadcast('git.changed', { paneId });
    }
  });

  registerHandlers({ router, store, pty, agents, usage, startedAt, resume: new ResumeTracker(startedAt), requestShutdown: () => void shutdown('rpc'), snapshots, guard, retries, guardMonitor, rules, indexer, slashCommands, charters, secrets, handoffs, teamDone, taskTokens, memory, reviews, onPaneClosed: (id) => {
    reviews.forget(id);
    teamDone.forget(id);
    taskTokens.forget(id);
    handoffs.forget(id);
    recorder.forget(id);
    slashCommands.forget(id);
    waits.markClosed(id);
    snapshots.forget(id);
    guard.forget(id);
    retries.forget(id);
    guardMonitor.forget(id);
    turnFlagger.forget(id);
    commandLog.forget(id);
    absence.forget(id);
    rules.forgetPane(id);
    charters.forget(id);
    secrets.forget(id);
    void connectorHub.stopPane(id);
  }, onProjectClosed: (id) => void connectorHub.stopProject(id) });

  port = await listenLoopback(http);
  usage.start();
  void indexer.start().catch((e) => log.warn('search backfill failed', { err: e instanceof Error ? e.message : String(e) }));
  guard.start();
  absence.start();
  connectorHub.start();
  // Worktrees no pane uses any more are only logged: deleting work is the user's call (B1).
  void (async () => {
    const projects = store.projects.recent(100);
    const used = projects.flatMap((p) => store.panes.listByProject(p.id)).flatMap((p) => (p.kind === 'agent' && p.config.worktree ? [p.config.worktree.path] : []));
    const orphans = await pruneOrphans(projects.map((p) => p.path), used);
    if (orphans.length > 0) log.info('orphan worktrees (not deleted)', { orphans });
  })().catch((e) => log.warn('worktree prune failed', { err: e instanceof Error ? e.message : String(e) }));
  await writeDaemonInfo({ pid: process.pid, port, version: APP_VERSION, startedAt, execPath: process.execPath });
  log.info('ready', { pid: process.pid, port, version: APP_VERSION });
  console.log(`quadro-daemon: ready on 127.0.0.1:${port}`);

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((e) => {
  console.error('quadro-daemon: fatal', e instanceof Error ? e.message : e);
  process.exit(1);
});
