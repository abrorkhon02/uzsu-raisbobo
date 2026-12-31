import { Bot, type BotConfig, type Transformer } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';
import { Access, type AccessStatus } from './access';
import { AnswerDelivery } from './bot/answerDelivery';
import { fallbackRegister, type AccessRegister } from './accessRegister';
import { Assistant } from './assistant';
import type { BriefProvider } from './brief/types';
import type { BriefFacts } from './skills/briefRoutine';
import { GroupAnswers } from './bot/answers';
import { callbackComposer, earlyCallbacksComposer, noteUndoComposer } from './bot/callbacks';
import { DEV_MESSAGE_READ_DAYS, devMessagesComposer } from './devMessages';
import type { FeedbackDesk } from './feedback/desk';
import { feedbackService, type FeedbackOptions } from './feedback/service';
import { ideasComposer } from './ideas';
import type { PrismaRecapStore } from './recaps/recapStore';
import { AppRecaps } from './recaps/service';
import { ContextBrief } from './memory/contextBrief';
import { calendarComposer } from './calendar/commands';
import * as calendarCopy from './calendar/copy';
import type { CalendarSettings } from './calendar/config';
import { GoogleClient, type FetchLike } from './calendar/google';
import { Meetings } from './calendar/meetings';
import { CalendarService } from './calendar/service';
import { DetailsService, formConfigured } from './details/service';
import { doorComposer } from './door/bot';
import { wrongDoor } from './door/copy';
import { DoorService } from './door/service';
import type { DoorLinks } from './config';
import { CodeAgent } from './code/agent';
import { spentModelCall } from './code/model';
import { CodeRepos, type CodeSource } from './github/code';
import type { BotContext } from './bot/context';
import { chatMovedComposer } from './bot/chatMoved';
import { groupGuard } from './bot/groupGuard';
import { introComposer } from './bot/intro';
import { stickerPackLink, type StickerConfig } from './stickers/config';
import { Stickers } from './stickers/service';
import { telegramFetcher, type FileFetcher } from './bot/attachments';
import { messageComposer } from './bot/messages';
import type { AnswerTurnDeps } from './bot/answerTurn';
import type { MemberPage } from './format/sources';
import { raisUrl, targetLink } from './pages/answerPages';
import { questionRole } from './questions/roles';
import { QuestionSender } from './questions/sender';
import { startValue } from './format/appLinks';
import { filterPlainLinks, telegramTargets, unaskedPolicy, withBotUsername, type TelegramTargets } from './format/links';
import { pollComposer } from './bot/polls';
import { recorder } from './bot/recorder';
import { topicRecorder } from './bot/topics';
import { MAX_RETRY_ATTEMPTS, MAX_RETRY_DELAY_SECONDS, rateLimitRetry } from './bot/rateLimitRetry';
import { addDays, berlinDate, systemClock, type Clock } from './clock';
import { DEFAULT_MEMBER_MONTHLY_BUDGET_USD, DEFAULT_MODEL, DEFAULT_MONTHLY_BUDGET_USD, DEFAULT_WEB_SEARCH_DAILY_PER_USER, STRONG_MODEL } from './config';
import { KeyedLock } from './keyedLock';
import type { KnowledgeIndex } from './knowledge/index';
import type { KnowledgeSource } from './notion/sync';
import { NotionView } from './notion/view';
import { OfficerScopes } from './linear/officerScope';
import { TeamAccess } from './linear/teamAccess';
import type { LinearClient } from './linear/types';
import { logError, type Logger } from './logger';
import { MailAccess } from './mail/access';
import type { Mailbox } from './mail/config';
import type { MailClient } from './mail/types';
import type { ModelClient } from './model/client';
import { groupRules, memberSystemBlocks, officerSystemBlocks, systemBlocks } from './model/prompt';
import { SpendLedger } from './model/spend';
import type { Transcriber } from './model/transcribe';
import type { People } from './people';
import { createReminders, type Reminders, type RemindersOptions } from './reminders/app';
import { LinearUsers } from './reminders/dueReads';
import { withShownLabels } from './linear/identifier';
import { PositionDesk } from './positions/desk';
import { LivePositions } from './positions/live';
import { PeopleReader } from './positions/reader';
import { Placement } from './positions/placement';
import { PositionService } from './positions/service';
import { InviteDesk } from './positions/inviteDesk';
import { InviteService } from './positions/inviteService';
import { GroupLeavings } from './positions/groupLeavings';
import { askLeftOver, groupLeavingsComposer } from './positions/groupLeavingTelegram';
import { Leaving } from './positions/leaving';
import { LeavingDesk } from './positions/leavingDesk';
import { LeavingTasks } from './positions/leavingTasks';
import { leavingComposer } from './positions/leavingDeskTelegram';
import { LeavingLinear } from './positions/leavingLinear';
import { LeavingRights } from './positions/leavingRights';
import { invitesComposer } from './positions/inviteTelegram';
import { TeamGroups } from './positions/teamGroups';
import { positionsComposer } from './positions/telegram';
import { homeTeam, NO_GROUPS, type DepartmentsConfig } from './reminders/departments';
import { syncPrivateMenus } from './commandMenu';
import { ActionService, type SavedRoutine } from './services/actions';
import { confirmCards, type ConfirmOutcome, type PressedCards } from './services/confirmCards';
import { LiveWork } from './bot/liveWork';
import { ChatMemory } from './memory/chatMemory';
import { Mentions } from './mentions/mentions';
import { membershipTracker } from './membership/tracker';
import type { Store } from './store/types';
import { randomPick, realSleep, TELEGRAM_MAX_TEXT, truncate, type Pick, type Sleep } from './text';
import { memberLinearToolList, memberToolList, officerToolList, toolList } from './tools/definitions';
import { ToolRunner } from './tools/runner';

/** The update types the bot asks Telegram for. `chat_member` always arrives: joins and leaves feed the membership register and the door. */
export const ALLOWED_UPDATES = ['message', 'edited_message', 'callback_query', 'my_chat_member', 'poll', 'poll_answer', 'chat_member'] as const;

export function allowedUpdates(): readonly (typeof ALLOWED_UPDATES)[number][] {
  return [...ALLOWED_UPDATES];
}

/** The door of the member chat; absent means the door features are off. */
export interface DoorOptions {
  memberChatId: number;
  /** Hours until the reminder; 0 means none. */
  reminderHours: number;
  links: DoorLinks;
  /** The old Wachter bot; its departure gets a farewell line. */
  wachterUserId?: number;
  /** Accounts the door ignores completely. */
  observerUserIds?: readonly number[];
}

/** The Google Calendar connection; absent means the calendar is off. */
export interface CalendarOptions {
  settings: CalendarSettings;
  /** Reaches Google; tests pass a fake. Default: the global fetch. */
  fetch?: FetchLike;
  /** Waits between reads of a new Meet link; tests pass one that does not wait. */
  sleep?: (ms: number) => Promise<void>;
  /** Random link secrets, states and verifiers; tests may fix them. */
  newSecret?: () => string;
}

export interface AppOptions {
  token: string;
  store: Store;
  logger: Logger;
  groupChatId: number;
  people: People;
  /** Contents of config/knowledge.md, or null: the exec fact sheet. */
  knowledge: string | null;
  /** Contents of config/knowledge.members.md, or null: the only fact sheet members get. */
  memberKnowledge?: string | null;
  /** True when the Notion knowledge base is configured: adds its prompt paragraph and tools. */
  notion?: boolean;
  /** The synced Notion pages; present only when Notion is configured. */
  knowledgeIndex?: KnowledgeIndex;
  /** The Notion client of each configured workspace: opens a pasted link to a page the last sync has not stored yet. */
  notionSources?: readonly KnowledgeSource[];
  model: ModelClient;
  linear: LinearClient;
  defaultModel?: string;
  strongModel?: string;
  /** The exec pool in USD a month. */
  monthlyBudgetUsd?: number;
  /** How long a context brief may take; tests shorten it. */
  briefTimeoutMs?: number;
  /** The member pool in USD a month. */
  memberMonthlyBudgetUsd?: number;
  /** Web searches per Telegram user and Berlin day; 0 turns web search off. */
  webSearchDailyPerUser?: number;
  clock?: Clock;
  /** Random source for the model joke of each preamble; Math.random when absent. */
  random?: () => number;
  /** The Bot API address; the lab points it at its own stand-in. Absent means Telegram. */
  apiRoot?: string;
  /** Set in tests so the bot never calls getMe. */
  botInfo?: UserFromGetMe;
  /** Delay function for Telegram 429 waits; tests pass one that does not wait. */
  sleep?: Sleep;
  /** Innermost API transformer. Tests pass the offline Telegram stub here. */
  transport?: Transformer;
  /** Chooses among text variants; tests pass a fixed choice. Default: random. */
  pick?: Pick;
  /** Ids of pending actions; default: random UUIDs. */
  newId?: () => string;
  /** Builds the morning brief on demand; the /brief command uses it. */
  brief?: BriefProvider;
  /** BRIEF_HOUR: when the morning brief comes to those who set no time of their own; absent, the chat tools know no brief. */
  briefHour?: number;
  /** The Linear users of every workspace; without it they are read through `linear`. */
  linearUsers?: LinearUsers;
  /** The sticker pack of the bot (config/stickers.json); without it no sticker is ever sent. */
  stickers?: StickerConfig | null;
  /** DONE_STATE_NAME: the Settings page counts a task in this state as done. */
  doneStateName: string;
  /** BRIEF_TELEGRAM_ID; read only by the fallback register, when `register` is absent. */
  briefTelegramId?: number;
  /**
   * The access register from config/access.json. Absent means the fallback:
   * people.json plus the Superheroes group, as before the register.
   */
  register?: AccessRegister;
  /** departments.json, which says in which country and team an exec stands. */
  departments?: DepartmentsConfig | null;
  /** The validated mailbox map; absent when mail is off. */
  mailboxes?: readonly Mailbox[];
  /** Builds the read-only client of one mailbox; present with mailboxes. */
  mailClientFor?: (mailbox: Mailbox) => MailClient;
  /** The Goose takeover (reminders, notices, boards); absent when REMINDERS_MODE is off. */
  reminders?: RemindersOptions;
  /** The door of the member chat; absent when the door features are off. */
  door?: DoorOptions;
  /** Downloads a file Telegram holds, by the path getFile gave; the default reads the Telegram file server. Tests pass a fake. */
  fetchFile?: FileFetcher;
  /** Turns a voice message into text; absent without an ElevenLabs key, and then voice gets a fixed line. */
  transcribe?: Transcriber;
  /** The Google Calendar connection; absent when the calendar is off. */
  calendar?: CalendarOptions;
  /** The code questions: the GitHub reader and the configured repositories; absent when off. */
  code?: { source: CodeSource; repos: readonly string[] };
  /** The owner's Telegram user id: the idea box digest, /ideas, the Take and Skip buttons and /dev exist only with it; null or absent turns them off. */
  ideasOwner?: number | null;
  /** Feedback cases; absent without config/feedback.json, and then nothing of them exists. */
  feedback?: FeedbackOptions;
  /** The recaps of what was asked in the Mini App; they exist only with this and `pages`. */
  recaps?: PrismaRecapStore;
  /** Asks whoever is above whether somebody who left a group has left UzSU. */
  askLeft?: boolean;
  /** Answer pages: the public host and the Mini App short name; absent when the pages are off. */
  pages?: { origin: string; shortName?: string };
  /** False switches the details form's rule, note, greeting and tools off; the pages stay. */
  detailsForm?: boolean;
}

export interface App {
  bot: Bot<BotContext>;
  actions: ActionService;
  /** At startup: ends actions a stopped process left running. Run before polling starts. */
  recover: () => Promise<void>;
  /** The questions people send through Rais; main.ts schedules its tick. */
  questions: QuestionSender;
  /** The register every right is read from: the files with the positions on top. */
  register: AccessRegister;
  positions: LivePositions;
  /** Where positions are claimed, decided and ended. */
  positionDesk: PositionDesk;
  /** Tells people about claims and takes their decisions; main.ts schedules its tick. */
  positionService: PositionService;
  /** Where invites by link are made, taken and taken back. */
  inviteDesk: InviteDesk;
  /** What the two people of an invite see of it. */
  invites: InviteService;
  /** Ends everything of somebody who leaves UzSU, step by step, and takes it back within a day. */
  leaving: Leaving;
  leavingDesk: LeavingDesk;
  /** Asks whoever is above when somebody with a position left a group; null while `askLeft` is off. */
  groupLeavings: GroupLeavings | null;
  /** Where each holder of a position has their tasks shown; main.ts reads the addresses once before the timers start. */
  places: Placement;
  /** Reads the positions again, then deletes the pictures of those whose last position has ended. */
  positionsTick: () => Promise<void>;
  /** Writes the command menus of the execs of this moment and takes them back from everybody else. */
  syncMenus: () => Promise<void>;
  /** One sweep: expire unanswered cards, end stranded actions, delete old actions and old member usage. */
  sweep: () => Promise<void>;
  /** Resolves when every answer in progress has finished. */
  idle: () => Promise<void>;
  /** Answers the bursts of messages still waiting for their quiet time, without waiting for it. */
  flushBursts: () => void;
  /** Stops polling Telegram, answers bursts still being collected, then waits for answers and the sweep in progress. */
  shutdown: () => Promise<void>;
  /** The mail access rule; null when mail is not configured. */
  mailAccess: MailAccess | null;
  /** Null while the calendar is off. */
  meetings: Meetings | null;
  /** The one spend guard of the process; every model caller outside the app goes through it too. */
  spend: SpendLedger;
  /** The access rule: the register's tiers plus live group membership. */
  access: Access;
  /** The only path that delivers answer content. */
  delivery: AnswerDelivery;
  /** The stored chat messages; main.ts schedules the daily purge on it. */
  memory: ChatMemory;
  /** The reminder features; null when they are off. */
  reminders: Reminders | null;
  /** The door of the member chat; null when the door features are off. */
  door: DoorService | null;
  /** Sends the cards and the news feedback cases owe; its tick runs each minute. `desk` serves its pages in the Mini App. Null while feedback is off. */
  feedback: { tick(): Promise<void>; desk: FeedbackDesk } | null;
  /** Sends the recaps of the Mini App that are due; its tick runs each minute. Null while they are off. */
  recaps: AppRecaps | null;
  /** Our own Telegram chats for the link rule, without the bot's username. */
  linkTargets: TelegramTargets;
  /** The Google Calendar connection; null when the calendar is off. main.ts serves its web routes. */
  calendar: CalendarService | null;
  /** Google OAuth and the Calendar API; null when the calendar is off. */
  google: GoogleClient | null;
  /** The details form's rule and the questions it holds. */
  details: DetailsService;
  /** What a web chat turn needs: the private chat's own assistant and lock, so a web turn and a private chat turn of one user never interleave. */
  answerDeps: AnswerTurnDeps;
}

export function createApp(options: AppOptions): App {
  const clock = options.clock ?? systemClock;
  const pick = options.pick ?? randomPick;
  const logger = options.logger;
  const config: BotConfig<BotContext> = {
    ...(options.botInfo ? { botInfo: options.botInfo } : {}),
    ...(options.apiRoot === undefined ? {} : { client: { apiRoot: options.apiRoot } }),
  };
  const bot = new Bot<BotContext>(options.token, config);
  if (options.transport) bot.api.config.use(options.transport);
  bot.api.config.use(
    rateLimitRetry({
      maxRetryAttempts: MAX_RETRY_ATTEMPTS,
      maxDelaySeconds: MAX_RETRY_DELAY_SECONDS,
      sleep: options.sleep ?? realSleep,
    }),
  );

  // Errors are logged by class and code only; the update is never logged.
  bot.catch((error) => logError(logger, error.error, 'update_failed'));

  const files =
    options.register ??
    fallbackRegister({
      people: options.people,
      groupChatId: options.groupChatId,
      ...(options.briefTelegramId === undefined ? {} : { briefTelegramId: options.briefTelegramId }),
      mailboxes: options.mailboxes ?? null,
    });
  // Everything that asks who has which rights asks this register, never the one of the files.
  const positions: LivePositions = new LivePositions({ files, people: options.people, departments: options.departments ?? null, store: options.store, clock, logger, execGroupsOf: (userId, lookups) => access.execGroupCountries(userId, lookups) });
  const { register } = positions;
  const linearUsers = options.linearUsers ?? new LinearUsers([options.linear], clock);
  const places = new Placement({ positions, store: options.store, people: options.people, users: linearUsers, linear: options.linear, logger });
  const access: Access = new Access({ api: bot.api, people: options.people, register, clock, logger });
  const positionDesk = new PositionDesk(positions, { byFiles: (userId) => positions.byFiles(userId), execNow: (userId) => access.execGroupCountries(userId) }, clock);
  // The one authority over who receives answer content; every answer path is handed this instance.
  const memory = new ChatMemory({
    store: options.store,
    access,
    clock,
    logger,
    people: options.people,
    ...(options.door === undefined ? {} : { doorChatId: options.door.memberChatId }),
  });
  /** The bot's own username; undefined until the bot has started. */
  const botUsername = (): string | undefined => (bot.isInited() ? bot.botInfo.username : undefined);
  const appButton = (address: string, isPrivate: boolean) => {
    const value = startValue(address);
    return value === null ? null : targetLink({ origin: options.pages?.origin, shortName: options.pages?.shortName, botUsername: botUsername(), value, isPrivate });
  };
  const questionLink = (value: string, isPrivate: boolean) => targetLink({ origin: options.pages?.origin, shortName: options.pages?.shortName, botUsername: botUsername(), value, isPrivate });
  // Our own chats for the link rule: every configured chat id and the configured t.me links.
  const linkTargets = telegramTargets(
    [options.groupChatId, ...register.groups.map((group) => group.chatId), ...(options.door ? [options.door.memberChatId] : [])],
    options.door ? Object.values(options.door.links) : [],
  );
  const questions = new QuestionSender({
    store: options.store,
    api: bot.api,
    access,
    people: options.people,
    clock,
    logger,
    links: () => unaskedPolicy(withBotUsername(linkTargets, botUsername())),
    button: (target) => questionLink(target, true),
    link: (target) => questionLink(target, false)?.url ?? null,
  });
  const delivery = new AnswerDelivery({ api: bot.api, access, reads: memory, store: options.store, clock, logger, sleep: options.sleep ?? realSleep, appButton });
  const officers = new OfficerScopes({ store: options.store, linear: options.linear, clock });
  const groupLinearTeams = (chatId: number): readonly string[] | null => register.groups.find((group) => group.chatId === chatId)?.linearTeams ?? null;
  const teamAccess = new TeamAccess({ owner: register.owner, officers, store: options.store, people: options.people, linear: options.linear, users: linearUsers });
  const calendarOptions = options.calendar;
  const google = calendarOptions
    ? new GoogleClient({
        client: calendarOptions.settings.client,
        fetch: calendarOptions.fetch ?? ((input, init) => fetch(input, init)),
        store: options.store,
        key: calendarOptions.settings.key,
        accountEmail: calendarOptions.settings.accountEmail,
        clock,
        logger,
        onAccountDropped: () => bot.api.sendMessage(calendarOptions.settings.adminTelegramId, calendarCopy.accountDropped, { link_preview_options: { is_disabled: true } }),
      })
    : null;
  const calendar =
    calendarOptions && google
      ? new CalendarService({
          settings: calendarOptions.settings,
          store: options.store,
          google,
          clock,
          logger,
          sendPrivate: (userId, text) => bot.api.sendMessage(userId, text, { link_preview_options: { is_disabled: true } }),
          ...(calendarOptions.newSecret ? { newSecret: calendarOptions.newSecret } : {}),
        })
      : null;
  // The meeting tools and cards exist only while the calendar is on.
  const meetings =
    calendarOptions && google
      ? new Meetings({ google, store: options.store, clock, logger, accountEmail: calendarOptions.settings.accountEmail, ...(calendarOptions.sleep ? { sleep: calendarOptions.sleep } : {}) })
      : null;
  const briefFacts: BriefFacts | null = options.brief === undefined || options.briefHour === undefined ? null : { gets: (userId) => register.brief.includes(userId), hour: options.briefHour };
  const stickers = new Stickers({ config: options.stickers ?? null, store: options.store, api: bot.api, logger, clock });
  const stickerLink = stickerPackLink(options.stickers ?? null);
  const stickerFeature = stickerLink === undefined ? {} : { stickerLink };
  // The reminders, which keep tasks for several people, are built further down; nothing is changed before that.
  const taskChanged = async (issueId: string): Promise<void> => void (await reminders?.shared.update(issueId));
  const actions: ActionService = new ActionService({
    taskChanged,
    // Both are built further down, and asked only once a task is to be deleted.
    deletion: () => ({ tasks, lock }),
    // Built further down, and asked only at a press.
    invites: { make: (userId, wish) => inviteDesk.make(userId, wish), share: (userId, id) => inviteDesk.share(userId, id), withdraw: (userId, id) => inviteDesk.withdraw(userId, id), shareOf: (place, code) => invites.shareOf(place, code) },
    leavings: { press: (userId, payload, cardId) => leavingDesk.press(userId, payload, cardId), begunBy: (cardId, payload) => leavingDesk.begunBy(cardId, payload), redraw: (departureId) => leavingDesk.redraw(departureId), view: (departureId, userId) => leavingDesk.view(departureId, userId) },
    questionStored: () => background(() => questions.tick()),
    nudges: () => reminders?.nudges ?? null,
    withdrawQuestion: (questionId, askerId) => questions.withdraw(questionId, askerId),
    statusRound: (askerId, chatId, round, officer): Promise<{ asked: number; notAsked: string[] }> => tools.statusRoundPressed(askerId, chatId, round, officer),
    store: options.store,
    linear: options.linear,
    officers,
    teamAccess,
    api: bot.api,
    access,
    clock,
    logger,
    memory,
    linkTargets,
    ideasInbox: options.ideasOwner != null,
    holdsKey: async (texts) => (await feedback?.chat.holdsKey(texts)) ?? false,
    ...(briefFacts === null ? {} : { brief: briefFacts }),
    stateKeptFor: options.people.all.map((person) => person.telegramId),
    people: options.people,
    register,
    ...(meetings ? { meetings } : {}),
    ...(options.knowledgeIndex ? { knowledge: options.knowledgeIndex } : {}),
    ...(options.notionSources ? { notionSources: options.notionSources } : {}),
    ...(options.newId ? { newId: options.newId } : {}),
  });
  const mailboxes = options.mailboxes ?? [];
  const mailClientFor = options.mailClientFor;
  const mail = mailboxes.length > 0 && mailClientFor ? { access: new MailAccess({ access, mailboxes }), mailboxes, clientFor: mailClientFor } : null;
  const spend = new SpendLedger({
    store: options.store,
    clock,
    logger,
    budgetsUsd: {
      exec: options.monthlyBudgetUsd ?? DEFAULT_MONTHLY_BUDGET_USD,
      member: options.memberMonthlyBudgetUsd ?? DEFAULT_MEMBER_MONTHLY_BUDGET_USD,
    },
  });
  const codeAgent = options.code
    ? new CodeAgent({
        repos: new CodeRepos(options.code.repos),
        source: options.code.source,
        call: spentModelCall(options.model, spend),
        model: options.defaultModel ?? DEFAULT_MODEL,
        clock,
        logger,
      })
    : null;
  const ideasOn = options.ideasOwner != null;
  const feedback =
    options.feedback === undefined
      ? null
      : feedbackService({
          ...options.feedback,
          api: bot.api,
          selfId: () => bot.botInfo.id,
          store: options.store,
          clock,
          logger,
          operatorId: options.ideasOwner ?? null,
          served: async (userId) => (await access.useStatus(userId, { fresh: true })) === 'allowed',
          background: (work) => background(work),
        });
  const detailsEnabled = options.detailsForm !== false;
  const detailsOn = detailsEnabled && formConfigured(options.pages);
  const tools = new ToolRunner({
    ideasInbox: ideasOn,
    // Built further down, and asked only while a turn runs.
    positions: { standing: (userId, rank) => structure.standing(userId, rank), directory: (userId) => structure.directory(userId), own: (userId) => positionService.own(userId), places: (userId) => inviteDesk.places(userId), invites: (userId) => inviteDesk.list(userId), leaving: () => leavingDesk, suspendedTasksOf: (reader, userId) => leavingDesk.suspendedAccounts(reader, userId) },
    questionRole: (userId) => questionRole(access, userId),
    questions,
    questionsChanged: () => background(() => questions.tick()),
    nudges: () => reminders?.nudges ?? null,
    ...(feedback === null ? {} : { feedback: feedback.chat }),
    ...(briefFacts === null ? {} : { brief: briefFacts }),
    ...(detailsOn ? { details: { open: (target) => details.open(target) } } : {}),
    linear: options.linear,
    people: options.people,
    doneStateName: options.doneStateName,
    actions,
    register,
    store: options.store,
    api: bot.api,
    clock,
    logger,
    memory,
    membership: (userId, chatId) => access.probeMember(userId, chatId),
    officers,
    teamAccess,
    ...(codeAgent ? { code: codeAgent } : {}),
    statusTeam: (person, chatId, named) => {
      const country = register.groups.find((group) => group.chatId === chatId)?.country;
      return country === undefined || person.telegramId === null || person.telegramIdByUsername ? named : places.teamIn(person.telegramId, country, named);
    },
    groupLinearTeams,
    groupCountry: (chatId) => register.groups.find((group) => group.chatId === chatId)?.country ?? null,
    teamChats: register.groups.filter((group) => group.kind === 'exec').map((group) => group.chatId),
    ...(meetings ? { meetings } : {}),
    ...(options.knowledgeIndex ? { knowledge: options.knowledgeIndex } : {}),
    ...(options.notionSources ? { notionSources: options.notionSources } : {}),
    ...(mail ? { mail: { access: mail.access, clientFor: mail.clientFor } } : {}),
  });
  const notion = options.notion === true;
  const toolFeatures = { knowledge: notion, calendar: meetings !== null, code: codeAgent !== null, ideas: ideasOn, feedback: feedback !== null, stickers: stickers.configured };
  const webSearchDailyPerUser = options.webSearchDailyPerUser ?? DEFAULT_WEB_SEARCH_DAILY_PER_USER;
  const webSearchOn = webSearchDailyPerUser > 0;
  const filterSummaryText = (text: string): string => {
    const links = unaskedPolicy(withBotUsername(linkTargets, botUsername()));
    return truncate(filterPlainLinks(text, links), TELEGRAM_MAX_TEXT);
  };
  /** The prompts, tool lists and group rules, with the details form's tools or without them. */
  const offer = (details: boolean) => {
    const features = { ...toolFeatures, details };
    const memberKnowledge = options.memberKnowledge ?? null;
    return {
      system: systemBlocks(options.knowledge, { notion, webSearch: webSearchOn, details, ideas: ideasOn, feedback: feedback !== null, ...stickerFeature }),
      toolDefinitions: toolList(features),
      memberSystem: memberSystemBlocks(memberKnowledge, { notion, webSearch: webSearchOn, details, ideas: ideasOn, feedback: feedback !== null, ...stickerFeature }),
      memberTools: memberToolList(features),
      memberLinearSystem: memberSystemBlocks(memberKnowledge, { linear: true, notion, webSearch: webSearchOn, details, ideas: ideasOn, feedback: feedback !== null, ...stickerFeature }),
      memberLinearTools: memberLinearToolList(features),
      officerSystem: officerSystemBlocks(memberKnowledge, { notion, details, ideas: ideasOn, feedback: feedback !== null, ...stickerFeature }),
      officerTools: officerToolList(features),
      officerUnlinkedSystem: officerSystemBlocks(memberKnowledge, { notion, linked: false, details, ideas: ideasOn, feedback: feedback !== null, ...stickerFeature }),
      officerUnlinkedTools: officerToolList({ ...features, linked: false }),
      groupRules: { exec: groupRules('exec', { notion, mail: mail !== null, details }), officer: groupRules('officer', { notion, details }), member: groupRules('member', { notion, details }), member_linear: groupRules('member_linear', { notion, details }) },
    };
  };
  const withForm = offer(true);
  const withoutForm = offer(false);
  // Read at each turn: the rule also goes off after the start, when the web server turns out not to listen.
  const offered = () => (details.active ? withForm : withoutForm);
  const assistant = new Assistant({
    ...(options.briefTimeoutMs === undefined ? {} : { briefTimeoutMs: options.briefTimeoutMs }),
    access,
    model: options.model,
    tools,
    store: options.store,
    memory,
    people: options.people,
    clock,
    ...(options.random ? { random: options.random } : {}),
    logger,
    pick,
    get system() {
      return offered().system;
    },
    get toolDefinitions() {
      return offered().toolDefinitions;
    },
    ...(mail ? { mail: mail.access } : {}),
    homeTeam: (chatId) => {
      const team = homeTeam(options.reminders?.departments ?? NO_GROUPS, chatId);
      return team === null ? null : withShownLabels(team);
    },
    get groupRules() {
      return offered().groupRules;
    },
    defaultModel: options.defaultModel ?? DEFAULT_MODEL,
    strongModel: options.strongModel ?? STRONG_MODEL,
    spend,
    webSearchDailyPerUser,
    members: register.members,
    get memberSystem() {
      return offered().memberSystem;
    },
    get memberTools() {
      return offered().memberTools;
    },
    get memberLinearSystem() {
      return offered().memberLinearSystem;
    },
    get memberLinearTools() {
      return offered().memberLinearTools;
    },
    // Linear is asked only for a linked person whose teams were not read in the last ten minutes.
    memberHasBoards: async (telegramId, chatId) => (chatId > 0 || (groupLinearTeams(chatId) ?? []).length > 0) && ((await officers.forTelegram(telegramId))?.teamIds.size ?? 0) > 0,
    get officerSystem() {
      return offered().officerSystem;
    },
    get officerTools() {
      return offered().officerTools;
    },
    ...(meetings ? { calendarConnected: () => meetings.connected() } : {}),
    get officerUnlinkedSystem() {
      return offered().officerUnlinkedSystem;
    },
    get officerUnlinkedTools() {
      return offered().officerUnlinkedTools;
    },
    officerLinked: (telegramId) => officers.linked(telegramId),
    labelSources: options.knowledgeIndex?.multiWorkspace === true,
    register,
    probeChat: (chatId) => bot.api.getChat(chatId).then(() => true, () => false),
    probeMember: (chatId, userId, lookups) => access.inGroup(userId, chatId, { lookups }),
    filterSummary: filterSummaryText,
  });

  // Answers and Linear changes run outside the update loop, so one slow
  // call does not hold up other people's messages and button presses.
  const running = new Set<Promise<void>>();
  const background = (work: () => Promise<void>): void => {
    const task = work()
      .catch((error: unknown) => logError(logger, error, 'answer_failed'))
      .finally(() => running.delete(task));
    running.add(task);
  };
  const groups = new TeamGroups({ api: bot.api, register, selfId: () => bot.botInfo.id, clock, logger });
  const formUrl = options.pages === undefined ? null : `https://${options.pages.origin}/app/details`;
  const positionService = new PositionService({
    store: options.store,
    linear: options.linear,
    people: options.people,
    api: bot.api,
    access,
    register,
    desk: positionDesk,
    groups,
    byFiles: (userId) => positions.byFiles(userId),
    nameOf: (userId) => questions.nameOf(userId),
    button: (target) => questionLink(target, true),
    formUrl,
    greeted: (userId) => stickers.peek(userId),
    background,
    clock,
    logger,
  });
  const inviteDesk = new InviteDesk({ positions, store: options.store, desk: positionDesk, facts: { byFiles: (userId) => positions.byFiles(userId), execNow: (userId) => access.execGroupCountries(userId) }, clock, logger });
  const invites = new InviteService({ store: options.store, desk: inviteDesk, positions: positionService, groups, access, api: bot.api, nameOf: (userId) => questions.nameOf(userId), formUrl, owner: register.owner, botUsername: () => bot.botInfo.username, clock, logger });
  const leavingRights = new LeavingRights({ byFiles: (userId) => positions.byFiles(userId), execNow: (userId, log) => access.execGroupCountries(userId, { log }) });
  const leavingLinear = new LeavingLinear({ linear: options.linear, teamAccess, access: register, people: options.people, store: options.store, clock, logger });
  const leaving = new Leaving({
    store: options.store,
    positions,
    rights: leavingRights,
    linear: leavingLinear,
    invites,
    nudgeEnded: (askerId, batch) => background(async () => void (await reminders?.nudges?.redraw(askerId, batch))),
    claims: positionService,
    groups,
    known: () => register.groups,
    access,
    api: bot.api,
    nameOf: (userId) => questions.nameOf(userId),
    background,
    changed: (id) => background(() => leavingDesk.went(id)),
    clock,
    logger,
  });
  const groupLeavings: GroupLeavings | null =
    options.askLeft !== true
      ? null
      : new GroupLeavings({ store: options.store.groupLeavings, positions, rights: leavingRights, leaving, groups, known: () => register.groups, execs: () => register.exec, owner: register.owner, ask: askLeftOver({ api: bot.api, nameOf: async (userId) => (await options.store.getMemberDetails(userId))?.fullName ?? (await questions.nameOf(userId)), logger }), clock, logger });
  const leavingTasks: LeavingTasks = new LeavingTasks({ linear: options.linear, teamAccess, accounts: leavingLinear, rights: leavingRights, positions, access, actions, people: options.people, doneStateName: options.doneStateName, taskChanged, tellOwner: (departure, count) => leavingDesk.tellOwner(departure, count), botToken: options.token, clock, logger });
  const leavingDesk: LeavingDesk = new LeavingDesk({ store: options.store, leaving, groupLeavings: () => groupLeavings, rights: leavingRights, linear: leavingLinear, tasks: leavingTasks, button: (target) => questionLink(target, true), positions, access, memory, api: bot.api, owner: register.owner, names: (userIds) => structure.names(userIds), clock, logger });
  const structure = new PeopleReader({ store: options.store, positions, people: options.people, groups: register.groups, departments: options.departments ?? null, owner: register.owner, access, api: bot.api, botToken: options.token, clock, logger });
  const positionsTick = async (): Promise<void> => {
    await positions.refresh();
    await places.refresh();
    await structure.deleteEndedPictures();
  };
  const idle = async (): Promise<void> => {
    while (running.size > 0) await Promise.all([...running]);
  };

  let stopping = false;
  const confirm = (userId: number, pressed: PressedCards): Promise<ConfirmOutcome> => {
    const run = confirmCards({ actions, store: options.store, access, memory, lock, logger, stopping: () => stopping }, userId, pressed);
    background(async () => void (await run.catch(() => undefined)));
    return run;
  };

  const endSavedCard = async (userId: number, cardId: string, saved: SavedRoutine): Promise<void> => {
    const { after } = await actions.endSavedCard(userId, cardId, saved);
    if (after !== undefined) background(after);
  };

  const routineCard = (userId: number, cardId: string) => actions.routineCard(userId, cardId);

  const work = new LiveWork(clock, pick);
  const answers = new GroupAnswers();
  const details = new DetailsService({ store: options.store, access, delivery, clock, logger, background, answers, enabled: detailsEnabled, pages: options.pages, botUsername, owner: register.owner });

  /** For the reminders, an `unknown` that only refusals of the person or of a chat caused is `denied`: the run ends instead of asking all day. */
  const settled = async (ask: (rule: Access) => Promise<AccessStatus>): Promise<AccessStatus> => {
    const lookups = { failed: false };
    const status = await ask(access.watched(lookups));
    return status === 'unknown' && !lookups.failed ? 'denied' : status;
  };

  const reminders = options.reminders
    ? createReminders({
        store: options.store,
        linear: options.linear,
        people: options.people,
        logger,
        clock,
        api: bot.api,
        access,
        teamAccess,
        ...options.reminders,
        placed: (departments: DepartmentsConfig) => places.departments(departments),
        groupChatId: options.groupChatId,
        briefRecipients: register.brief,
        stickers,
        raisUrl: () => raisUrl(botUsername(), options.pages?.shortName),
        inApp: (taskUrl: string) => appButton(taskUrl, true)?.url,
        // Without config/access.json only the people of people.json are written to.
        mayUse: (userId: number) =>
          register.on
            ? settled((rule) => rule.useStatus(userId, { fresh: true }))
            : Promise.resolve(options.people.byTelegramId(userId) && register.exec.includes(userId) ? 'allowed' : 'denied'),
        inChat: (userId: number, chatId: number) => access.probeMember(userId, chatId),
        details,
        // Without config/access.json the reminders keep their people.json rules.
        ...(register.on
          ? {
              execGate: async (userId: number, chatId: number, options?: { replay?: boolean; fresh?: boolean }) => {
                if (options?.replay !== true) return settled((rule) => rule.execStatusIn(userId, chatId, { fresh: options?.fresh === true }));
                return (await access.admitTurn(userId, chatId)).kind === 'exec' ? 'allowed' : 'denied';
              },
            }
          : {}),
      })
    : null;

  const tasks = { linear: options.linear, users: linearUsers, people: options.people, doneStateName: options.doneStateName };
  const notionView = options.notionSources === undefined ? null : new NotionView({ sources: options.notionSources, store: options.store, register, clock, logger });
  const mentions = new Mentions({ store: options.store, access, tasks, clock, ...(options.knowledgeIndex ? { knowledge: options.knowledgeIndex } : {}), ...(notionView ? { pages: notionView } : {}) });
  const lock = new KeyedLock();
  const recaps =
    options.recaps === undefined || options.pages === undefined
      ? null
      : new AppRecaps({
          api: bot.api, store: options.recaps, lock, origin: options.pages.origin, clock, logger, background,
          words: {
            access,
            memory,
            brief: new ContextBrief({ model: options.model, spend, logger, ...(options.briefTimeoutMs === undefined ? {} : { timeoutMs: options.briefTimeoutMs }) }),
            links: () => unaskedPolicy(withBotUsername(linkTargets, botUsername())),
          },
        });
  // Ahead of everything: nothing else sees the code of an invite.
  bot.use(invitesComposer({ invites, background, logger }));
  if (recaps !== null) {
    bot.api.config.use(recaps.onSent);
    // Ahead of every handler: some keep a message to themselves.
    bot.use(recaps.onWritten);
  }
  const doorOptions = options.door;
  const doorService = doorOptions
    ? new DoorService({
        store: options.store,
        api: bot.api,
        logger,
        clock,
        groupChatId: doorOptions.memberChatId,
        reminderHours: doorOptions.reminderHours,
        pick,
        links: doorOptions.links,
        ...(doorOptions.wachterUserId === undefined ? {} : { wachterUserId: doorOptions.wachterUserId }),
        ...(doorOptions.observerUserIds === undefined ? {} : { observerUserIds: doorOptions.observerUserIds }),
      })
    : null;
  // Ahead of the group guard: a group that moved to a new id is not left for it.
  bot.use(chatMovedComposer({ groups: register.groups, store: options.store, logger, clock, ownerId: options.ideasOwner ?? null, ...(doorOptions ? { memberChatId: doorOptions.memberChatId } : {}) }));
  bot.use(groupGuard(logger, register.groups.map((group) => group.chatId), doorOptions ? { memberChatId: doorOptions.memberChatId, wrongDoor } : undefined));
  // Learns forum topic names from every group message of the allowed chats, before the handlers.
  bot.use(topicRecorder({ store: options.store, clock, logger, background }));
  // Before the door and the recorder: records joins, leaves and message presence of known groups.
  bot.use(
    membershipTracker({
      store: options.store,
      access,
      ...(doorOptions === undefined ? {} : { doorChatId: doorOptions.memberChatId }),
      clock,
      logger,
      joins: {
        join: (chatId, userId, firstName) => details.join(chatId, userId, firstName),
        leave: (chatId, userId) => {
          details.leave(chatId, userId);
          if (groupLeavings !== null) background(() => groupLeavings.left(chatId, userId));
        },
      },
    }),
  );
  // When the member chat is also a registered members group, addressed text there reaches member Q&A.
  const memberQuestions = doorOptions !== undefined && register.on && register.groups.find((group) => group.chatId === doorOptions.memberChatId)?.kind === 'members';
  // Ahead of whatever keeps or reads a message: a reply to a card about a claim brings the card along, and with it an address.
  bot.use(positionsComposer({ service: positionService, invites, logger }));
  bot.use(leavingComposer({ desk: leavingDesk, logger }));
  if (groupLeavings !== null) bot.use(groupLeavingsComposer({ groupLeavings, desk: leavingDesk, actions, background, logger }));
  // Before every handler that answers or swallows an update: the door drops edits in the member chat, so storing comes first.
  // Ahead of the recorder too: what is written for a feedback case is not kept in chat memory.
  if (feedback !== null) bot.use(feedback.chat.composer());
  bot.use(recorder({ memory, background }));
  // Ahead of every command composer: an answer to the development session may itself start with another command.
  if (options.ideasOwner != null) bot.use(devMessagesComposer({ store: options.store, logger, clock, ownerId: options.ideasOwner }));
  bot.use(introComposer({ access, logger, guide: { notion }, answers, memberQuestions, ...(doorOptions ? { memberChatId: doorOptions.memberChatId } : {}) }));
  // /whatsnew paging works for anyone in the chat, and buttons of answers sent before details became a quote are stale for everyone, ahead of the door and the exec gate.
  bot.use(earlyCallbacksComposer(logger));
  // Ahead of the card presses, which would answer the arrow of a note as stale.
  bot.use(noteUndoComposer({ notes: options.store.notes, access, clock, logger }));
  const { knowledgeIndex } = options;
  const memberPage: MemberPage | undefined = knowledgeIndex && ((pageId) => knowledgeIndex.memberPage(pageId));
  if (doorOptions && doorService) {
    bot.use(doorComposer({ service: doorService, store: options.store, logger, memberChatId: doorOptions.memberChatId, pick, memberQuestions, answers }));
  }
  // Reminder buttons and commands come before RaisBobo's own handlers; the door handles the member chat first.
  if (reminders) bot.use(reminders.composer);
  // /calendar answers the admin's private chat before the question path; installed only while the calendar is on.
  if (calendarOptions && calendar) bot.use(calendarComposer({ adminTelegramId: calendarOptions.settings.adminTelegramId, logger, service: calendar }));
  // /ideas and the Take and Skip buttons come before the card presses, which would answer an idea button as stale.
  if (options.ideasOwner != null) bot.use(ideasComposer({ store: options.store, logger, clock, ownerId: options.ideasOwner }));
  bot.use(callbackComposer({ access, actions, logger, lock, background }));
  bot.use(pollComposer({ store: options.store, logger, clock }));
  const messages = messageComposer({
    access,
    delivery,
    details,
    assistant,
    lock,
    logger,
    pick,
    background,
    ...(options.brief ? { brief: options.brief } : {}),
    briefRecipients: register.brief,
    changedByReply: async (userId, repliedTo) => {
      const card = actions.cardOfReply(userId, repliedTo);
      return card === undefined ? null : actions.cardUnderChange(userId, card);
    },
    ...(calendarOptions ? { calendarAdmin: calendarOptions.settings.adminTelegramId } : {}),
    people: options.people,
    store: options.store,
    linear: options.linear,
    teamAccess,
    clock,
    sleep: options.sleep ?? realSleep,
    answers,
    memory,
    fetchFile: options.fetchFile ?? telegramFetcher(options.token),
    spend,
    ...(options.transcribe ? { transcribe: options.transcribe } : {}),
    linkTargets,
    ...(memberPage ? { memberPage } : {}),
    ...(options.pages ? { pages: options.pages } : {}),
    feedback: feedback !== null,
    work,
    questions,
  });
  bot.use(messages.composer);

  let sweeping: Promise<unknown> = Promise.resolve();
  let menus: Promise<void> | null = null;
  /** One at a time, each from the execs of its moment, so that an older list is never written last. */
  const syncMenus = (): Promise<void> => {
    menus = (menus ?? Promise.resolve()).then(async () => {
      await syncPrivateMenus(bot.api, logger, {
        exec: register.exec,
        brief: register.brief,
        former: positions.former,
        reminders: reminders?.mode === 'all',
        ...(options.ideasOwner == null ? {} : { ideasOwner: options.ideasOwner }),
        feedback: options.feedback !== undefined,
        ...(options.calendar ? { calendarAdmin: options.calendar.settings.adminTelegramId } : {}),
      }).catch((error: unknown) => logError(logger, error, 'command_sync_failed'));
    });
    return menus;
  };
  // Before the first call, at the start, nothing is known to be shown.
  positions.onExecChange(() => {
    if (menus !== null) background(syncMenus);
  });
  const sweep = (): Promise<void> => {
    const result = sweeping.then(async () => {
      access.evictExpired();
      details.evictExpired();
      // The action, door and member-usage sweeps are independent: one failing does not skip the others.
      // Member usage keeps today and yesterday; older days are deleted.
      const outcomes = await Promise.allSettled([
        actions.sweep(),
        doorService?.sweep(),
        register.members === null ? undefined : options.store.pruneMemberUsage(addDays(berlinDate(clock()), -1)),
        options.store.pruneWebSearchUsage(addDays(berlinDate(clock()), -1)),
        options.store.stickers.prune(addDays(berlinDate(clock()), -1)),
        options.store.pruneDevMessages(new Date(clock().getTime() - DEV_MESSAGE_READ_DAYS * 24 * 60 * 60 * 1000)),
        calendar?.sweep(),
        meetings?.sweep(),
        questions.purge(),
        reminders?.nudges?.purge(),
      ]);
      for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
    });
    sweeping = result.catch(() => undefined);
    return result;
  };

  const shutdown = async (): Promise<void> => {
    stopping = true;
    const recapsStopped = recaps?.stop();
    await bot.stop().catch((error: unknown) => logError(logger, error, 'bot_stop_failed'));
    // A burst still waiting for its quiet time is answered now, not lost.
    messages.flushBursts();
    details.flushWelcomes();
    await idle();
    await sweeping;
    await reminders?.idle();
    await recapsStopped;
  };

  const recover = async (): Promise<void> => {
    const interrupted = await actions.interruptStranded(clock());
    if (interrupted > 0) logger.info({ event: 'actions_interrupted', count: interrupted }, 'stranded actions interrupted');
    await questions.recover();
    await reminders?.nudges?.recover();
  };

  return {
    bot, register, positions, positionDesk, positionService, inviteDesk, invites, leaving, leavingDesk, groupLeavings, places, positionsTick, syncMenus, actions, questions, recover, sweep, idle, meetings, flushBursts: messages.flushBursts, shutdown, mailAccess: mail?.access ?? null, spend, access, delivery, memory, reminders, door: doorService, feedback, recaps, linkTargets, calendar, google, details,
    answerDeps: { positionService, leavingDesk, leavingTasks, leavingCards: { post: (payload, userId) => actions.proposeOnPage(payload, userId), read: (userId, cardId) => actions.ownLeavingCard(userId, cardId) }, inviteDesk, invites, structure, questionDesk: { sender: questions, changed: () => background(() => questions.tick()), api: bot.api, fetchFile: options.fetchFile ?? telegramFetcher(options.token), people: options.people, cards: actions }, questionMention: (userId) => questions.claimMention(userId), access, nudges: () => reminders?.nudges ?? null, details, assistant, mentions, lock, logger, store: options.store, memory, clock, linkTargets, spend, work, tasks, taskChanged, teamAccess, ...(stickers.configured ? { stickers: true } : {}), ...(notionView ? { notionView } : {}), briefRecipients: register.brief, ...(options.brief ? { brief: options.brief } : {}), confirmCards: confirm, openCards: (...asked) => actions.openCards(...asked), cardUnderChange: (...asked) => actions.cardUnderChange(...asked), createRights: (userId) => actions.createRights(userId), createByPerson: (userId, payload, ids, same) => actions.createByPerson(userId, payload, ids, same), routineCard, endSavedCard, ...(options.transcribe ? { transcribe: options.transcribe } : {}), ...(memberPage ? { memberPage } : {}), ...(options.pages ? { pages: options.pages } : {}) },
  };
}
