/** The places of the app with a picture of their own, and Rais and Mosh. */
export type NotePlace = 'people' | 'tasks' | 'pages' | 'questions' | 'skills' | 'feedback' | 'rais' | 'mosh';

/** One release note: what people can do after an update, in plain words. */
export interface PatchNote {
  /** `YYYY-MM-DD-n`, unique, listed oldest first. */
  id: string;
  /** `MAJOR.MINOR`, increasing with every release, e.g. `0.1`. */
  version: string;
  /** `YYYY-MM-DD`, the day the release shipped. */
  date: string;
  title: string;
  /** One short sentence each, starting with what Rais can now do. */
  items: string[];
  /** The place in the app the note is about, whose picture and colour What's new shows beside it; without one, a gift box. */
  place?: NotePlace;
  /** Written after the release shipped: shown by /whatsnew, never announced. */
  backfilled?: true;
}

/** Every patch note, oldest first. A user-visible change adds a note at the end. */
export const PATCH_NOTES: readonly PatchNote[] = [
  {
    id: '2026-12-09-1',
    version: '0.1',
    date: '2026-12-09',
    backfilled: true,
    title: 'The member chat door',
    items: [
      'Rais now minds the UzSU Germany member chat door: he welcomes new members, takes their Done button, sends the 48 hour reminder and tidies up his messages.',
    ],
  },
  {
    id: '2026-12-15-1',
    version: '0.2',
    date: '2026-12-15',
    backfilled: true,
    title: 'Wider answers, one Notion index and a clearer brief',
    items: [
      'Rais reads the UzSU Germany and UzSU UK Notion workspaces as one index, and names the country on each page.',
      'The morning brief gives one line per service, split by country.',
      'Members can ask Rais about life in Germany and the UK, student life, events and Linear, and get a short answer with a joke for anything unrelated.',
      'Off-topic replies from Rais are funnier, and he says honestly when he has no idea.',
      'Short answers show whole, and Linear issue numbers in answers become links. Rais also leads with the general answer when the UzSU pages do not cover a question.',
      'Rais can see what you replied to, puts several changes from one message on one confirmation card, and records card outcomes in the chat history.',
      'Long answers show a summary with the full text in an expandable quote, and Rais can introduce himself with a guide to what he can do.',
      'Members get 100 questions a day, the member budget gets its own line in the monthly report, and Rais introduces himself when added to a group.',
      'The collapsed details of an answer are titled Detailed answer.',
    ],
  },
  {
    id: '2026-12-16-1',
    version: '0.3',
    date: '2026-12-16',
    backfilled: true,
    title: 'Chat memory, people and priorities',
    items: [
      'Rais remembers chats: he can recall what was said, forget a message on request and save a decision for good, keeps a 7 day window and purges old memories after 90 days.',
      'The model joke is four lines long, and the last line stays hidden as a spoiler.',
      'The bot calls itself Rais and keeps other bots out of its jokes.',
      'A pasted Notion link opens live for leadership, and Notion syncs every two hours.',
      'Rais sees the whole chat when he answers, and related memories are recalled for every message.',
      'Answers stay in one message unless the details run past 350 characters.',
      'Chat memory uses the registered names of people and can find their messages by person.',
      'An opinion answer states its verdict once.',
      'Rais introduces himself as the elder of UzSU, and his guide to what he can do is grouped into titled sections.',
      'Rais keeps a register of UzSU people: leadership can look people up by name, team, role or country, and add or change entries on a card they confirm.',
      'Rais knows which person the current message came from, and issue cards can set priority.',
    ],
  },
  {
    id: '2026-12-17-1',
    version: '0.4',
    date: '2026-12-17',
    title: 'Voice, live status and safer history',
    items: [
      'Send Rais a voice message, or reply to one with a mention, and he answers what was said. Voice messages up to 5 minutes.',
      'While he works, Rais shows what he is doing with a small rotating status.',
      'Rais reads photos, images and PDFs you send or reply to.',
      'Rais deletes his record of past actions and usage after 24 months.',
      'If Rais stops running, the owner gets an alert within about ten minutes.',
      'Polls Rais makes with names shown let members add their own options, up to 12 in all.',
      'In Rais\'s answers, only links to Linear, Notion, studentsunion.uz and our own Telegram chats stay clickable; other links show as plain text.',
    ],
  },
  {
    id: '2026-12-17-2',
    version: '0.5',
    date: '2026-12-17',
    title: 'Notion links and a calmer status',
    items: [
      'Notion page links on app.notion.com stay clickable again.',
      'The status line shows only Rais\'s rotating words; the typing dots at the top show he is working.',
      'Rais can search the web, up to 50 searches a person a day, and the sources he cites are clickable.',
      'When Rais proposes a change, the card is the whole answer: no extra message.',
    ],
  },
  {
    id: '2026-12-17-3',
    version: '0.6',
    date: '2026-12-17',
    title: 'Reminders, polls, Notion editing and release notes',
    items: [
      'Rais keeps chat memory for 180 days and gives each answer the last 100 messages word for word plus a summary of the 100 before.',
      'Leadership can create, append to and change text on indexed Notion pages, each change on a confirmation card.',
      'Leadership can post polls, close them, see results and pin messages, all behind confirmation cards.',
      'Rais sets reminders: in a chat for leadership on a confirmation card, and private reminders for everyone.',
      'The summary of Rais\'s guide names every section it lists, and private reminders no longer tell people to press Start.',
      'Rais tells the owner what is new after each update, and answers /whatsnew with the latest notes.',
      'When Rais changes a Linear task, he leaves a comment on the issue with the old and new value.',
      'Rais can read his own release notes, so he can answer what changed.',
    ],
  },
  {
    id: '2026-12-17-4',
    version: '0.7',
    date: '2026-12-17',
    title: 'Release notes for everyone',
    items: [
      'Anyone can read what is new in Rais: /whatsnew works in private chats and in every group, with no special access needed.',
      'Every update now has a version and a date: /whatsnew shows the latest three, /whatsnew all lists every version, and /whatsnew 0.7 opens one version.',
      'Rais reads the same versioned release notes when asked what changed, and cites the version and date exactly.',
      'The /whatsnew command appears in the menu for private chats and groups, and in the help text.',
    ],
  },
  {
    id: '2026-12-17-5',
    version: '0.8',
    date: '2026-12-17',
    title: 'Pings',
    items: [
      'Ask Rais to ping who has not voted yet: he tags everyone in the chat who has not answered the poll.',
      'Ask Rais to ping anyone on the people register: he tags them, with or without a username.',
    ],
  },
  {
    id: '2026-12-17-6',
    version: '0.9',
    date: '2026-12-17',
    title: 'Officers and open chats',
    items: [
      'Anyone in a UzSU chat can now ask Rais a question.',
      'Members can ask up to 200 questions a day.',
      'Member answers are fuller, with room for more detail.',
      'Officers can read and change Linear tasks in the teams they belong to: due dates, status, assignee, priority, comments and new tasks, each on a confirmation card, up to 20 changes a day.',
    ],
  },
  {
    id: '2026-12-17-7',
    version: '0.10',
    date: '2026-12-17',
    title: 'Folded release notes',
    items: [
      '/whatsnew lists every version with its date and title, each folded so it opens with a tap.',
      'Questions about structure and roles start from the Structure page, and a role without a confirmed holder shows as not named.',
      'Charts, trees and tables fit a phone screen.',
      'When Rais gets something wrong and is corrected, he gives the fixed answer straight away.',
    ],
  },
  {
    id: '2026-12-19-8',
    version: '0.11',
    date: '2026-12-19',
    title: 'Messages in a row',
    items: [
      'Several messages sent together get one answer.',
      'Rais reads forwarded messages as someone else\'s words.',
      'A message sent while he is still answering gets a reply only when it changes the answer.',
      'Rais reads public Google Docs, Sheets and Slides from a link.',
      'Email addresses in his answers show in full and stay copyable.',
    ],
  },
  {
    id: '2026-12-19-9',
    version: '0.12',
    date: '2026-12-19',
    title: 'Meetings from chat',
    items: [
      'Ask Rais to schedule a meeting and he sets it up in Google Calendar with an open Meet link, after you press Do it.',
      'He can also list your meetings, move them, add or remove people, and cancel them; invitees get Google\'s own emails.',
      'Only the person who asked for a meeting, or leadership, can change or cancel it.',
      'Opinions open with TL;DR and Actual opinion, and folded details are titled Details.',
    ],
  },
  {
    id: '2026-12-21-1',
    version: '0.13',
    date: '2026-12-21',
    place: 'tasks',
    title: 'Bigger cards, videos and safer Linear changes',
    items: [
      'Ask for several Linear changes in one message and they arrive on one card: new issues, updates and comments together.',
      'Execs can confirm cards of up to 100 steps, shown in pages; members and officers keep up to 10.',
      'Linear invites also work from your own voice note or a reply to Rais.',
      'Videos and video files addressed to Rais are transcribed and answered like voice notes.',
      'Rais checks your access again right before every Linear change, and says plainly when a change may already be in Linear instead of sending it twice.',
      'Mail alerts keep sorted mail when the daily budget runs out.',
    ],
  },
  {
    id: '2026-12-21-2',
    version: '0.14',
    date: '2026-12-21',
    place: 'rais',
    title: 'Names heard right',
    items: [
      'Rais now spells UzSU, ORZU and member names right when he reads a voice note.',
    ],
  },
  {
    id: '2026-12-21-3',
    version: '0.15',
    date: '2026-12-21',
    place: 'feedback',
    title: 'Ideas for the developer',
    items: [
      'Rais now offers to send an idea to the developer when you ask for something he cannot do yet, and sends it only when you press the button.',
    ],
  },
  {
    id: '2026-12-21-4',
    version: '0.16',
    date: '2026-12-21',
    place: 'rais',
    title: 'Full answers and the Rais app',
    items: [
      'Rais now opens a long answer as a full page in the Rais app.',
      'Rais now chats in the app with the same history as your private chat.',
      'Rais now posts an answer from the app into a group you choose.',
    ],
  },
  {
    id: '2026-12-21-5',
    version: '0.17',
    date: '2026-12-21',
    title: 'Bigger files',
    items: [
      'Rais now reads PDFs up to 20 MB.',
      'Rais now listens to voice messages up to 10 MB.',
    ],
  },
  {
    id: '2026-12-22-1',
    version: '0.18',
    date: '2026-12-22',
    title: 'GIFs and stickers',
    items: ['Rais now looks at the GIFs and stickers you send him, as a still picture.'],
  },
  {
    id: '2026-12-22-2',
    version: '0.19',
    date: '2026-12-22',
    place: 'people',
    title: 'Getting to know you',
    items: [
      'New people fill in a short form first: name, email and position. Rais then answers what they asked meanwhile.',
      'Change your own details any time: ask Rais in your own words.',
      'Meeting invitations also find people by the name and email they gave in the form.',
    ],
  },
  {
    id: '2026-12-22-3',
    version: '0.20',
    date: '2026-12-22',
    title: 'Use a Meet link you already have',
    items: [
      'Reply to a posted Google Meet link and ask Rais to put it in the calendar: the invitation leads to that room, not a new one.',
      "The room's host decides who gets in.",
    ],
  },
  {
    id: '2026-12-22-4',
    version: '0.21',
    date: '2026-12-22',
    place: 'rais',
    title: 'Reactions in the chat',
    items: [
      'In the Rais chat you can put an emoji on any answer, and tap it again to take it off.',
      'Now and then Rais puts one on your message too.',
    ],
  },
  {
    id: '2026-12-22-5',
    version: '0.22',
    date: '2026-12-22',
    title: 'Files in the chat',
    items: ['You can now add photos, PDFs and GIFs to a question in the Rais chat, up to five at once.'],
  },
  {
    id: '2026-12-22-6',
    version: '0.23',
    date: '2026-12-22',
    title: 'Spreadsheets and documents',
    items: [
      'Rais now also reads spreadsheets, documents, slides and text files, such as XLSX, CSV, DOCX and PPTX. Send one in Telegram or in the Rais chat and ask about it.',
      'He reads the text only. For charts, pictures and layout, send a PDF.',
    ],
  },
  {
    id: '2026-12-22-7',
    version: '0.24',
    date: '2026-12-22',
    place: 'rais',
    title: 'Voice messages in the Rais chat',
    items: [
      'Rais now also takes voice messages in the Rais chat. Tap the microphone, speak and send, and the words show under your message.',
    ],
  },
  {
    id: '2026-12-22-8',
    version: '0.25',
    date: '2026-12-22',
    title: 'Files posted in groups',
    items: ['Ask Rais in your private chat about a photo, PDF or document posted in a group you are in. He finds it, opens it and answers from it.'],
  },
  {
    id: '2026-12-22-9',
    version: '0.26',
    date: '2026-12-22',
    title: 'The Rais chat stays up to date',
    items: ['New messages and answers now appear in the open Rais chat by themselves, also when you come back to it or wrote to Rais in Telegram.'],
  },
  {
    id: '2026-12-22-10',
    version: '0.27',
    date: '2026-12-22',
    title: 'Chat summaries as pages',
    items: ['Ask Rais in private to sum up a group chat and he puts the whole summary on a page you can read, ask about and come back to for 30 days. Only you can open it.'],
  },
  {
    id: '2026-12-22-11',
    version: '0.28',
    date: '2026-12-22',
    title: 'iPhone photos and shorter long messages',
    items: [
      'Send Rais photos straight from an iPhone, in the Rais chat or in Telegram. The HEIC format works now.',
      'A long message of yours now shows its first lines in the Rais chat. Tap Show more to see all of it.',
    ],
  },
  {
    id: '2026-12-22-12',
    version: '0.29',
    date: '2026-12-22',
    place: 'rais',
    title: 'Answers that keep their sources',
    items: [
      'The pages an answer rests on stay under it when you come back to the Rais chat, and are listed on the full answer too. Web answers have a link you can open.',
      'Rais no longer gives up when a question takes many steps. He answers with what he found and says what is missing.',
      'A chat summary comes in the language you ask in.',
    ],
  },
  {
    id: '2026-12-22-13',
    version: '0.30',
    date: '2026-12-22',
    title: 'Corrections and better search',
    items: [
      'Correct yourself and Rais replaces the waiting card with the corrected one. He also remembers which cards were done or cancelled.',
      'Forward a few messages and then type your question. Rais waits for it and answers once.',
      'Rais finds more in the UzSU pages, also when you use other words than the page does.',
      'Cards show dates like 22 Dec 2026, 18:27 Berlin, with UK time beside it for people in the UK. Task cards name the owner.',
      'Invited to a meeting? Ask Rais when it is and who can cancel it.',
    ],
  },
  {
    id: '2026-12-22-14',
    version: '0.31',
    date: '2026-12-22',
    title: 'Links that open and wider screens',
    items: [
      'Links in answers open again, in Telegram and in the app. Before a site Rais does not know, the app shows you the full address and asks.',
      'The app uses the room on tablets and computers. The wider the window, the wider the chat.',
    ],
  },
  {
    id: '2026-12-22-15',
    version: '0.32',
    date: '2026-12-22',
    place: 'rais',
    title: 'Straighter answers',
    items: [
      'Rais says that something is noted, saved or tracked only when it really is.',
      'If a change only partly worked, Rais tells you what was done and checks first, so nothing is created twice.',
      'Correct yourself after pressing Do it and Rais changes the existing task instead of making a second one.',
      'Answers posted to a group carry their sources, and summaries say how many messages were read.',
      'People in the UK see UK time beside Berlin time and get UK pages and groups first.',
    ],
  },
  {
    id: '2026-12-23-1',
    version: '0.33',
    date: '2026-12-23',
    place: 'rais',
    title: 'Threads and separate chats',
    items: [
      'You can start a thread on any answer in the Mini App and keep asking there, without filling up your main chat.',
      'You can open separate chats for separate topics, name them, and find them all in the menu. They stay in the Mini App.',
      'Threads and separate chats are only yours. Rais deletes them 180 days after the last message.',
      'You can delete an answer or a whole chat, and Undo brings it back for a few seconds.',
      'Rais only answers questions in threads. Ask him in a chat when he should change something.',
    ],
  },
  {
    id: '2026-12-24-1',
    version: '0.34',
    date: '2026-12-24',
    place: 'skills',
    title: 'Your own skills',
    items: [
      'Give a request you send often a name, then just send the name: /monday. Type / in the Mini App and choose New skill, or save a message you already sent.',
      'Your skills are only yours. They work in the Mini App and in your private chat with Rais.',
      'Executives and leadership can say "run /monday every Monday at 9" and the answer arrives by itself, up to three skills each.',
      'Type / and open Routines to see what comes by itself: the daily brief, your skills and your reminders. Switch each on or off there.',
      'Send /skills to see everything Rais can do for you, and /my_feedback to see the feedback you sent.',
      'The daily brief now starts with your meetings of the day, and in the Mini App it is a card you can read at a glance.',
    ],
  },
  {
    id: '2026-12-25-1',
    version: '0.35',
    date: '2026-12-25',
    title: 'Routines',
    items: [
      'Tell Rais to do something regularly, such as "every Friday at 17:00 list what is still open", and he does it by himself. This is for executives and leadership.',
      'Add "only when it matters" and he stays quiet when there is nothing to say.',
      'Routines and reminders now have a page each. Type / and choose Routines or Reminders to change them, or to switch one on or off.',
      'The same new task for people on several boards is one card.',
      'When the iPhone keeps the microphone from Rais, the message about it has an Allow button that leads to the switch.',
      'The card of an invite to Linear says which role the person gets. While the workspace is on the free plan, that is admin.',
      'After an invite that failed, "try again" is enough. Rais no longer asks for the name a second time.',
    ],
  },
  {
    id: '2026-12-25-2',
    version: '0.36',
    date: '2026-12-25',
    place: 'tasks',
    title: 'My tasks and Settings',
    items: [
      'Press your name in the menu of the Mini App for Settings: your tasks, the morning brief, routines, reminders, memory, skills and your feedback in one place.',
      'My tasks shows your Linear tasks by status. Open one to read it, move it or comment on it, all without leaving the app.',
      'Ask Rais on a task takes that task along with your question.',
      'What Rais can do lists example requests. Press one and it stands in the message field, ready to change and send.',
      'My feedback is the new name of My cases. Type /my_feedback to open it.',
      'In your own chat in the app, the cards of invites and meetings show the real email addresses.',
    ],
  },
  {
    id: '2026-12-25-3',
    version: '0.37',
    date: '2026-12-25',
    place: 'pages',
    title: 'The Notion pages in the app',
    items: [
      'Pages in the menu of the Mini App shows the Notion pages of your branch: guides, rules, events and partners, with a search over all of them. No Notion account needed, except for attached files, which open in Notion.',
      'Open a page to read it with its checklists, tables and links, and go on to the next one.',
      'Ask Rais on a page takes that page along with your question.',
      'Pages is there for the team members Rais knows from the people register. Global sees Germany and the UK.',
    ],
  },
  {
    id: '2026-12-25-4',
    version: '0.38',
    date: '2026-12-25',
    place: 'tasks',
    title: 'My tasks in the menu',
    items: [
      'My tasks now stands in the menu of the Mini App below Notion pages, with the number of your open tasks, and no longer in Settings.',
      'The pages in the menu are now called Notion pages.',
      'My tasks lists up to 500 open tasks.',
      'Search your tasks by title, team or number, such as DEIT-12.',
      'Filter them by due date, workspace, team, status and priority, and choose their order.',
      'Long groups show the first 5 tasks, then Show more.',
      'Select words on a Notion page and ask Rais about them without leaving the page.',
    ],
  },
  {
    id: '2026-12-26-1',
    version: '0.39',
    date: '2026-12-26',
    place: 'tasks',
    title: 'New tasks come complete',
    items: [
      'Rais now proposes a priority and labels for every new task, and the card shows them with the column.',
      'New tasks go to the To do column, unless the team really works from its backlog.',
      'Name a column, a priority or a label yourself and yours is used.',
      'Reply to a message with only his name, and Rais works on that message.',
    ],
  },
  {
    id: '2026-12-26-2',
    version: '0.40',
    date: '2026-12-26',
    place: 'rais',
    title: 'A calmer chat',
    items: [
      'The actions of every message now stand right under it, on answers of Rais and on your own messages, with no tap first.',
      'A tap on a message no longer lifts or moves it.',
      'The popup about your Telegram chat no longer shows when the card is already in front of you.',
      'Rais takes every request for the developer, with no daily limit.',
      'Text made for copying has its own copy button, and its words wrap instead of running off the side.',
      'A copied picture can be pasted into the message field, on Android too.',
      'With pictures or files attached, the microphone stands beside the send button, and they go with your voice message.',
      'Tap a picture to see it full screen, then pinch or double tap to zoom. This works until you close the app.',
      'On Android, voice messages recorded one after another ask for the microphone only once. It is asked again after you leave the app or after 10 minutes.',
    ],
  },
  {
    id: '2026-12-27-1',
    version: '0.41',
    date: '2026-12-27',
    place: 'tasks',
    title: 'Quick actions on your tasks',
    items: [
      'Right click a task, or hold it on your phone, to change it straight from My tasks.',
      'Change the status, priority, assignee, deadline and labels of your tasks, in the list or in the task.',
      'Cancel a task you no longer need, or give it to somebody else, and undo it if that was a slip.',
      'Edit the title and text of your tasks in the app.',
      'Make a new task with the plus beside the filter, if you may create tasks.',
      'Urgent and high priority tasks have a small mark in the list.',
    ],
  },
  {
    id: '2026-12-27-2',
    version: '0.42',
    date: '2026-12-27',
    place: 'tasks',
    title: 'Tasks and pages from an answer, right in the app',
    items: [
      'Tap a link to one of your tasks or to a Notion page in an answer, and choose to open it in Rais or in the browser.',
      'Back brings you to the same place in the chat.',
      'A task number in an answer is a link when the answer has that task among its links.',
    ],
  },
  {
    id: '2026-12-27-3',
    version: '0.43',
    date: '2026-12-27',
    title: 'Open in Rais from under a message',
    items: [
      'Under an answer in Telegram, buttons now open one of your tasks or a Notion page in Rais or in the browser, as you choose.',
      'When Rais can’t show you that task or page, it says so and offers the browser.',
    ],
  },
  {
    id: '2026-12-27-4',
    version: '0.44',
    date: '2026-12-27',
    place: 'pages',
    title: 'Rais removes and changes text in Notion',
    items: [
      'Rais can now remove lines from a Notion page, on a card that shows them first. Notion keeps them in the page history.',
      'Rais can now change words on a Notion page, such as a date, on a card that shows the line before and after.',
    ],
  },
  {
    id: '2026-12-27-5',
    version: '0.45',
    date: '2026-12-27',
    place: 'tasks',
    title: 'Leaders can delete a task in the app',
    items: [
      'Leaders can delete one of their own tasks from its menu in My tasks. One question comes first, and sub-tasks go with it.',
      'Undo brings the task back right after. A leader can delete 10 tasks a day.',
    ],
  },
  {
    id: '2026-12-27-6',
    version: '0.46',
    date: '2026-12-27',
    place: 'people',
    title: 'One card for Linear access',
    items: [
      'Leaders can invite somebody to several Linear workspaces with one card.',
      'Leaders can remove somebody from a Linear team, suspend them or let them back in with one card, as far as their role allows.',
    ],
  },
  {
    id: '2026-12-28-1',
    version: '0.47',
    date: '2026-12-28',
    place: 'tasks',
    title: 'One task for several people',
    items: [
      'Name several people for one task and Rais makes a part for each of them, with one post in the group that shows who is done.',
      'Everybody presses Done for their own part; with the last one the task closes and whoever asked hears about it.',
      'Ideas, faults and reports for the developer all go through Rais with one card.',
    ],
  },
  {
    id: '2026-12-28-2',
    version: '0.48',
    date: '2026-12-28',
    place: 'questions',
    title: 'Questions through Rais',
    items: [
      'Leaders, execs and officers can ask several people something through Rais, with files, and get all answers in one list.',
      'Whoever is asked replies in Telegram or taps Answer; only the person who asked reads the answer.',
    ],
  },
  {
    id: '2026-12-28-3',
    version: '0.49',
    date: '2026-12-28',
    place: 'people',
    title: 'Positions, people and invites',
    items: [
      'Name your position in Your details, and whoever is above you confirms it.',
      'The People page in the app shows who is who, as a list and a map, with photos and avatars.',
      'Leaders and execs invite somebody by a link with their name and position, on the People page or by asking Rais.',
    ],
  },
  {
    id: '2026-12-29-1',
    version: '0.50',
    date: '2026-12-29',
    place: 'tasks',
    title: 'Remind and delete by asking Rais',
    items: [
      'Ask Rais to remind somebody of a task, now or at a time you name.',
      'Leaders and execs who may delete a task can also ask Rais to do it, with Undo.',
      'Tasks and reminders follow the team you are confirmed in.',
    ],
  },
  {
    id: '2026-12-29-2',
    version: '0.51',
    date: '2026-12-29',
    place: 'people',
    title: 'Somebody left UzSU',
    items: [
      'Leaders and execs can end what somebody who left UzSU had: open their page under People, or tell Rais.',
      'Rais shows what ends, and it can be taken back for a day.',
      'Their open tasks can be handed over from the same card.',
    ],
  },
  {
    id: '2026-12-30-1',
    version: '0.52',
    date: '2026-12-30',
    place: 'mosh',
    title: 'Mosh sleeps on My tasks',
    items: ['Mosh sleeps on My tasks when nothing is open. Tap him to pet him, tap again to let him sleep.'],
  },
  {
    id: '2026-12-31-1',
    version: '0.53',
    date: '2026-12-31',
    place: 'tasks',
    title: 'The boards of your teams',
    items: [
      'Rais shows you the boards and tasks of the Linear teams you are in. Tasks assigned to you are always there.',
      'This goes for leaders and execs too. To see the board of another team, have yourself added to that team in Linear.',
    ],
  },
  {
    id: '2027-01-01-1',
    version: '0.54',
    date: '2027-01-01',
    place: 'tasks',
    title: 'The whole board of your team',
    items: [
      'Everybody in a Linear team sees its whole board: in the app from the title of My tasks, in the chat by asking Rais.',
      'Everybody in the team may assign, move and change its tasks, with Undo.',
      'If your account is not linked to Linear yet, ask for it under My tasks.',
    ],
  },
  {
    id: '2027-01-01-2',
    version: '0.55',
    date: '2027-01-01',
    place: 'mosh',
    title: 'New Mosh pictures',
    items: ['The eight profile pictures of Mosh are new. If you picked one, it changes by itself.'],
  },
  {
    id: '2027-01-01-3',
    version: '0.56',
    date: '2027-01-01',
    place: 'people',
    title: 'Your own profile in the menu',
    items: [
      'Your picture and name stand at the bottom of the menu. They open My profile, where you change your picture and find the settings.',
      'People, My tasks, Notion pages and Questions come first in the menu, then your chats.',
      'My details opens without loading the app again.',
    ],
  },
  {
    id: '2027-01-01-4',
    version: '0.57',
    date: '2027-01-01',
    place: 'people',
    title: 'People, team by team',
    items: [
      'People shows UzSU as tiles: open a country to see each team by its picture and faces, then a team to see who works under whom, region by region.',
      'Roles come from the Structure pages in Notion. People who are not on Rais yet are shown too.',
      'Ask Rais who does what in a team, and he answers the same as the page.',
      'The sign at the top of a country shows it as a map, where each department opens into its people.',
    ],
  },
  {
    id: '2027-01-01-5',
    version: '0.58',
    date: '2027-01-01',
    place: 'people',
    title: 'Your profile in tiles',
    items: [
      'My profile is made of tiles, and the one for reminders shows your next one.',
      'My details shows you on a card as you fill it in, and you pick your country and team by their pictures.',
    ],
  },
  {
    id: '2027-01-01-6',
    version: '0.59',
    date: '2027-01-01',
    place: 'rais',
    title: 'Rais at the top of the chat',
    items: [
      'Rais looks out large from the top of your chat, and steps back to a small picture while you read or type.',
      'While he works with one of his tools, he takes out his magnifying glass.',
      'A reaction now sits on the corner of its message.',
    ],
  },
  {
    id: '2027-01-01-7',
    version: '0.60',
    date: '2027-01-01',
    title: 'Feedback and Skills have moved',
    items: [
      'Give feedback and My feedback are now in My profile, under Feedback, and typing /feedback works as before.',
      'Skills, with What Rais can do, is in My profile under Skills, and Morning brief is the first row of Routines.',
    ],
  },
  {
    id: '2027-01-01-8',
    version: '0.61',
    date: '2027-01-01',
    title: 'A new look in colour',
    items: [
      'The menu shows large coloured tiles, with the number of your open tasks and of the questions waiting for you.',
      'My tasks is grouped into Late, Next 7 days and Later, with the most urgent task on top.',
      'People, My profile, What\'s new, Questions, Notion pages, Skills and Feedback carry the same colours and pictures.',
    ],
  },
  {
    id: '2027-01-02-1',
    version: '0.62',
    date: '2027-01-02',
    title: 'Easier on the phone',
    items: [
      'Every task shows three dots again, the list stays where it is when you open them, and everything you press answers under your finger.',
      'People shows calm faces, short roles and one plus to fill a free place.',
      'The buttons at the top of the chat are easier to see, and drawers close softly.',
      'Open in Rais App comes first under a task in Telegram, and task links in an answer open in Rais too.',
    ],
  },
  {
    id: '2027-01-02-2',
    version: '0.63',
    date: '2027-01-02',
    title: 'Sent and read',
    place: 'rais',
    items: [
      'Rais now shows the time on your messages in the app, with one check once they have arrived and two once he has read them.',
    ],
  },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** A note date as people read it, e.g. `8 Dec 2026`. */
export function formatNoteDate(date: string): string {
  const [year, month, day] = date.split('-');
  const name = MONTHS[Number(month) - 1];
  if (year === undefined || day === undefined || name === undefined) return date;
  return `${Number(day)} ${name} ${year}`;
}

/** The note with this exact version, or undefined. */
export function noteByVersion(version: string, notes: readonly PatchNote[] = PATCH_NOTES): PatchNote | undefined {
  return notes.find((note) => note.version === version);
}

/** A note as the chat's answer about what is new gets it: without what only the app's page shows. */
export function toldNote({ place: _place, ...note }: PatchNote): Omit<PatchNote, 'place'> {
  return note;
}

/** The newest `count` notes, newest first. */
export function latestNotes(count: number, notes: readonly PatchNote[] = PATCH_NOTES): PatchNote[] {
  return notes.slice(-count).reverse();
}
