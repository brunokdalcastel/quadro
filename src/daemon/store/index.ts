import type { DatabaseSync } from 'node:sqlite';
import { nullLogger, type Logger } from '../log.js';
import { createConnectorsRepo } from './repos/connectorsRepo.js';
import { createEventsRepo } from './repos/eventsRepo.js';
import { createGroupsRepo } from './repos/groupsRepo.js';
import { createMemoryRepo } from './repos/memoryRepo.js';
import { createNotesRepo } from './repos/notesRepo.js';
import { createPanesRepo } from './repos/panesRepo.js';
import { createProjectsRepo } from './repos/projectsRepo.js';
import { createSearchRepo } from './repos/searchRepo.js';
import { createSettingsRepo } from './repos/settingsRepo.js';
import { createTranscriptRepo } from './repos/transcriptRepo.js';

export function createStore(db: DatabaseSync, log: Logger = nullLogger) {
  return {
    db,
    projects: createProjectsRepo(db),
    panes: createPanesRepo(db),
    groups: createGroupsRepo(db),
    notes: createNotesRepo(db),
    transcript: createTranscriptRepo(db),
    settings: createSettingsRepo(db),
    search: createSearchRepo(db),
    events: createEventsRepo(db),
    memory: createMemoryRepo(db),
    connectors: createConnectorsRepo(db, log),
  };
}
export type Store = ReturnType<typeof createStore>;
