import type { TestSet } from './support/checks.ts';
import { exposedFunctions } from './agents/exposed-functions.ts';
import { isolation } from './agents/isolation.ts';
import { twentyAgents } from './agents/twenty-agents.ts';
import { answerSize } from './answers/answer-size.ts';
import { changes } from './answers/changes.ts';
import { easilyMissed } from './answers/easily-missed.ts';
import { look } from './answers/look.ts';
import { outcomes } from './answers/outcomes.ts';
import { pageText } from './answers/page-text.ts';
import { references } from './answers/references.ts';
import { requests } from './answers/requests.ts';
import { comparedWithAPerson } from './detection/compared-with-a-person.ts';
import { detectionSites } from './detection/detection-sites.ts';
import { appLinks, appLinksInFrames } from './dialogs/app-links.ts';
import { httpAuth } from './dialogs/http-auth.ts';
import { onlyAPerson } from './dialogs/only-a-person.ts';
import { pastWarnings, withoutHttps } from './dialogs/past-warnings.ts';
import { permissions } from './dialogs/permissions.ts';
import { printing } from './dialogs/printing.ts';
import { questions } from './dialogs/questions.ts';
import { warnings } from './dialogs/warnings.ts';
import { bigFiles, files } from './files/downloads-and-uploads.ts';
import { filePickers } from './files/file-pickers.ts';
import { inputUnderLoad } from './input/input-under-load.ts';
import { interactions } from './input/interactions.ts';
import { shadowRootsAndFrames } from './input/shadow-roots-and-frames.ts';
import { blockingCommand } from './jobs/blocking-command.ts';
import { endlessLoops, endlessLoopsInEvents, endlessLoopsInTimers } from './jobs/endless-loops.ts';
import { interruptedCalls } from './jobs/interrupted-calls.ts';
import { jobsAfterADay } from './jobs/jobs-after-a-day.ts';
import { jobs } from './jobs/jobs.ts';
import { lateMessages } from './jobs/late-messages.ts';
import { listeners } from './jobs/listeners.ts';
import { stopping } from './jobs/stopping.ts';
import { timeLimits } from './jobs/time-limits.ts';
import { otherMachine, updatesOnTwoMachines } from './machines/other-machine.ts';
import { updates, updatesWithExtension } from './machines/updates.ts';
import { behindAMaximisedWindow, focus } from './person/focus.ts';
import { asIfAlone } from './person/as-if-alone.ts';
import { movingAbout } from './person/moving-about.ts';
import { personsTabs, personsTabsServer, personsTabsWindow } from './person/persons-tabs.ts';
import { typing, typingInPersonsTabs } from './person/typing.ts';
import { untouchedBrowsing } from './person/untouched-browsing.ts';
import { logins } from './secrets/logins.ts';
import { markedSecret } from './secrets/marked-secret.ts';
import { passwords } from './secrets/passwords.ts';
import { browserKilled, browserRestart } from './tabs/browser-restart.ts';
import { profiles } from './tabs/profiles.ts';
import { tabNames } from './tabs/tab-names.ts';
import { unusedTabs, unusedTabsForHours } from './tabs/unused-tabs.ts';
import { whichTab } from './tabs/which-tab.ts';

/** The long ones first, so that at the end nothing waits for a single one. */
export const SETS: readonly TestSet[] = [
  blockingCommand,
  listeners,
  personsTabs,
  endlessLoops,
  endlessLoopsInEvents,
  jobs,
  passwords,
  updates,
  updatesWithExtension,
  otherMachine,
  updatesOnTwoMachines,
  unusedTabs,
  unusedTabsForHours,
  files,
  bigFiles,
  stopping,
  isolation,
  exposedFunctions,
  interruptedCalls,
  inputUnderLoad,
  outcomes,
  easilyMissed,
  requests,
  profiles,
  comparedWithAPerson,
  timeLimits,
  interactions,
  questions,
  logins,
  focus,
  behindAMaximisedWindow,
  pageText,
  shadowRootsAndFrames,
  endlessLoopsInTimers,
  browserRestart,
  browserKilled,
  look,
  references,
  changes,
  appLinks,
  appLinksInFrames,
  printing,
  filePickers,
  permissions,
  warnings,
  pastWarnings,
  withoutHttps,
  httpAuth,
  onlyAPerson,
  personsTabsWindow,
  personsTabsServer,
  jobsAfterADay,
  markedSecret,
  twentyAgents,
  whichTab,
  tabNames,
  untouchedBrowsing,
  answerSize,
  typing,
  typingInPersonsTabs,
  movingAbout,
  asIfAlone,
  detectionSites,
  lateMessages,
];
