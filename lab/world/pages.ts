import type { KnowledgeWorkspace } from '../../src/store/types';

export interface LabPage {
  id: string;
  workspace: KnowledgeWorkspace;
  title: string;
  /** Published to the web, so members see it too. */
  published: boolean;
  /** Days since the last edit. */
  editedDaysAgo: number;
  text: string;
}

const id = (n: number): string => `1ab00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const page = (n: number, workspace: KnowledgeWorkspace, title: string, published: boolean, editedDaysAgo: number, text: string): LabPage => ({ id: id(n), workspace, title, published, editedDaysAgo, text: text.trim() });

/** Invented knowledge pages in the form the Notion reader gives them: headings after a blank line, table cells split by |. */
export const LAB_PAGES: readonly LabPage[] = [
  page(1, 'DE', 'Structure', false, 9, `
UzSU Germany lab structure. Updated after the autumn assembly.

Leadership
Chairperson: Anora Labzoda (also Global Chairperson)
Head of IT: Jahon Sinovov
Operations officer: Bahrom Mashqov
IT officer: Sardor Taxminov
Head of Partners: Dilshod Sinovzoda
Web officer: Sardor Namunazoda

How the teams work together
Operations runs events, member support and partners. IT runs the website, the accounts and the bot. Every team has one lead and reports to the chairperson on the first Monday of the month.

Team | Lead | Meets | Chat
Leadership | Anora Labzoda | Monday 19:00 | Lab Leadership DE
Operations | Bahrom Mashqov | Wednesday 18:30 | Lab Spring Festival
IT | Jahon Sinovov | Thursday 20:00 | Lab IT Team

Open positions
Finance lead, since October. Applications go to info@lab.example.`),
  page(2, 'DE', 'Welcome guide for new members', true, 20, `
This page is the first stop for everyone who has just joined. It takes about ten minutes.

First week
1. Fill in the details form in the app, so the team can reach you.
2. Introduce yourself in Lab Members Germany: name, city, what you study.
3. Read the event calendar and pick one event to visit.
4. Ask for your member card if you want the partner discounts.

What membership gives you
- Free entry to all regular events
- Discounts at partner shops, see the page Partner discounts
- Help with registration, insurance and housing questions
- A mentor for the first semester, if you ask before the end of the first month

What we expect
Be kind in the chats, answer when somebody asks for help in your city, and tell the organisers if you cannot come after signing up.

Links
Website: https://www.lab.example/germany
Event calendar: https://www.lab.example/germany/events?view=month&year=current
Details form: open the app and tap Your details`),
  page(3, 'DE', 'Spring Festival plan', false, 2, `
The Spring Festival is the largest event of the year: about 350 guests, music, food and a small fair.

Key facts
Date: {+88}
Place: Kulturhaus Musterstadt, hall 2, Beispielstrasse 14, 10999 Berlin
Budget: 8,400 EUR, of which 3,000 EUR is still open
Lead: Bahrom Mashqov, deputy Nilufar Mashqova

Budget
Item | Planned EUR | Spent EUR | Who
Hall and cleaning | 2,600 | 1,300 | Bahrom
Sound and light | 1,450 | 0 | Madina
Food | 2,300 | 0 | Nilufar
Artists | 1,200 | 400 | Kamola
Printing | 350 | 90 | Madina
Insurance and permits | 500 | 0 | Bahrom

Timeline
[x] Reserve the hall
[x] First call with the caterer
[ ] Pay the second half of the hall by {+12}
[ ] Permit for open fire in the courtyard by {+20}
[ ] Open ticket sales on {+35}
[ ] Volunteer briefing one week before

Risks
The courtyard permit takes four weeks. If it does not arrive, plov is cooked outside the city and delivered, which costs about 300 EUR more.
The second sponsor has not signed. Without them the light show is dropped.`),
  page(4, 'DE', 'Partner discounts', true, 31, `
Show your member card before you pay. Discounts do not add up with other offers.

Partner | City | Discount | Valid until
Teehaus Beispiel | Berlin | 15 percent on food | {+190}
Druckerei Muster | Munich | 20 percent on printing | {+60}
Reisebuero Probe | online | 25 EUR off flights above 400 EUR | {+120}
Sprachschule Test | Aachen, online | First month free | {+300}

How to add a partner
Write to Bahrom with the name, the discount and a contact person. He signs the agreement and adds the row here.

A partner does not accept the card?
Take the name of the shop and the date and tell the Operations team. Please do not argue at the counter.`),
  page(5, 'DE', 'Travel cost refunds', false, 45, `
Refunds are for volunteers who travel for an official task. Private visits to events are not covered.

What is refunded
- Train, second class, up to 80 EUR per trip
- Regional tickets in full
- Car: 0.20 EUR per kilometre, up to 60 EUR
- Overnight stay only when agreed before the trip, up to 55 EUR per night

How to get the money back
1. Ask your team lead before you travel.
2. Keep every ticket and invoice.
3. Send the form with scans to info@lab.example within 30 days after the trip.
4. The money arrives within 14 days after approval.

Limits
Each team has 600 EUR per half year. Above that the chairperson decides. A request that arrives later than 30 days is refused, even with tickets.`),
  page(6, 'DE', 'Accounts and access for new officers', false, 14, `
Checklist for the first day of a new officer. Owner: Jahon Sinovov.

Accounts
[ ] Mail address name@lab.example
[ ] Notion guest access to the team space
[ ] Linear seat in the right team
[ ] Added to the exec group in Telegram
[ ] Two-step sign-in switched on everywhere

Rules
Shared passwords are not used. Whoever leaves a role loses access on the same day. A lost phone is reported to IT at once, day or night.

Who gives what
System | Who | Usual time
Mail | Sardor | 1 day
Linear | Jahon | same day
Notion | Jahon | same day
Website editor | Sardor | 2 days`),
  page(7, 'DE', 'Website guide', false, 28, `
How to change something on https://www.lab.example/germany

Small text changes
Write a task in the IT team in Linear with the page address, the old text and the new text. It is live within two working days.

News and events
Every news post needs a title of at most 70 characters, a picture 1600 by 900 and a text of 80 to 300 words. Send it to Sardor by Thursday noon for a post on Friday.

What not to do
Do not send texts as a screenshot. Do not use pictures found on the internet. Do not publish names or photos of members without their written yes.

Languages
Pages exist in Uzbek, English and German. A page goes live only when all three are ready.`),
  page(8, 'DE', 'Housing help', true, 12, `
Finding a room is the hardest part of the first months. This page collects what worked for our members.

Before you arrive
Apply for the student residence on the day you get your admission. In Munich and Berlin the wait is two to four semesters, in Aachen about one.
Look for a temporary room for the first six weeks. Sublets are easier to get than normal contracts.

Papers landlords ask for
- Passport and visa
- Proof of income or a guarantee from a parent
- A certificate that you have no rent debts, if you rented before
- SCHUFA report, only after you have lived in Germany for a while

How to spot a scam
The landlord is abroad and sends the key by post after a transfer. The price is far below the others. You cannot see the flat. Never pay before you have signed a contract and seen the room.

Registration
Register your address within two weeks after moving in. You need the form Wohnungsgeberbestaetigung, signed by the landlord.

People who help
Berlin: Madina Labzodaeva. Munich: Nilufar Mashqova. Aachen: Otabek Namunaev.`),
  page(9, 'DE', 'Meeting notes: leadership, last Monday', false, 5, `
Present: Anora, Jahon, Bahrom, Malika (online)

Decisions
1. The Spring Festival keeps its date, {+88}. Bahrom pays the second half of the hall by {+12}.
2. The member card becomes digital. Jahon brings a first version to the next meeting.
3. The finance lead position is advertised again until {+21}.

Discussed, not decided
Whether the UK pays a share of the festival artists. Malika asks her team and answers by {+4}.
Whether tickets cost 12 or 15 EUR. Nilufar collects what other student groups charge.

Tasks
Who | What | Until
Bahrom | Permit request for the courtyard | {+3}
Jahon | Prototype of the digital member card | {+10}
Malika | Answer about the shared artist budget | {+4}
Anora | Talk to the second sponsor | {+7}

Next meeting: Monday 19:00.`),
  page(10, 'UK', 'Structure', false, 16, `
UzSU UK lab structure.

Leadership
Head of UK: Malika Namunaeva
Events officer: Kamola Tajribaeva
UK Secretary: Gulnora Mashqzoda

Regions
Region | Contact | Members
Yorkshire | Sevara Sinovova | 64
Scotland | Daler Tajribaev | 38
London | open | 121

The UK team reports to the Global Chairperson, Anora Labzoda, once a quarter.`),
  page(11, 'UK', 'UK events handbook', false, 24, `
How we run an event in the UK, from idea to thank-you note.

Six weeks before
Pick a date that is not in exam season. Book the room through the student union of the host university: it is free for societies.

Four weeks before
Publish the event, open sign-up, ask for allergies. Order food for 80 percent of the sign-ups: about one in five does not come.

On the day
Two people at the door, one person who only takes pictures, one first-aider. Doors open 30 minutes before the start.

After
Send the thank-you note within three days, with a form of three questions. File receipts within a week.

Costs per guest
Kind | GBP per guest
Tea evening | 3.50
Film night | 2.00
Formal dinner | 28.00
Sports day | 5.50`),
  page(12, 'UK', 'Student visa questions', true, 40, `
General information for members. It is not legal advice: the international office of your university decides about your case.

Working hours
During term most degree students may work up to 20 hours a week. In the holidays full time is usually allowed. Check the text on your own visa.

Changing the course
Talk to the international office before you change anything. A new course may need a new visa.

Travel
Carry your passport, your visa status and a letter from the university when you come back after the holidays.

Useful contacts
International office Leeds: https://www.lab.example/uk/contacts#leeds
International office Glasgow: https://www.lab.example/uk/contacts#glasgow`),
  page(13, 'UK', 'Mentoring programme', true, 18, `
Older students help newer ones for one term.

How it works
Each mentor has at most two students. The pairs meet once every two weeks, online or in person, for about 45 minutes.

Topics people usually ask about
- Writing essays and citing sources
- Finding a part-time job
- Registering with a doctor
- Dealing with homesickness

Sign up
Write to Kamola with your city, your subject and two times a week that suit you. Pairs are made on the first of each month.

This term
Mentors | Students | Waiting
14 | 23 | 5`),
  page(14, 'UK', 'UK budget overview', false, 7, `
All numbers in GBP, current half year.

Area | Budget | Spent | Left
Events | 3,200 | 1,870 | 1,330
Travel | 900 | 415 | 485
Printing | 250 | 260 | -10
Mentoring | 400 | 85 | 315

Notes
Printing is over because the welcome booklet was printed twice. The difference is taken from events.
The formal dinner needs a separate decision of the leadership: it would cost about 2,200.`),
  page(15, 'DE', 'Questions members ask most', true, 6, `
Short answers. If something is missing, ask in Lab Members Germany.

Is membership free?
Yes. Some events have a ticket price.

How do I get a member card?
Fill in your details in the app. The card is sent by mail within a week.

Can I bring a friend who is not a member?
Yes, to every open event. Closed events say so in the invitation.

I moved to another city. What now?
Change the city in the app under Your details. The regional contact writes to you.

Who can sign a letter for my university?
Bahrom Mashqov. Send the text at least five working days before you need it.

How do I leave?
Write one sentence to info@lab.example. Your data is deleted within 30 days.`),
];
