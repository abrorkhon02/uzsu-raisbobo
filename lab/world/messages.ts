import type { ChatKey } from './people';

/** One talk in a group: how many days ago it began, and its lines as "name: words", a few minutes apart. */
export interface Talk {
  chat: ChatKey;
  daysAgo: number;
  threadId?: number;
  lines: readonly string[];
}

const talk = (chat: ChatKey, daysAgo: number, text: string, threadId?: number): Talk => ({ chat, daysAgo, lines: text.trim().split('\n'), ...(threadId === undefined ? {} : { threadId }) });

const TALKS: readonly Talk[] = [
  talk('leadership', 13.2, `
anora: Good morning everyone. Agenda for Monday: festival budget, digital member card, finance lead.
jahon: I can show a sketch of the card. Five minutes is enough.
bahrom: Festival numbers are ready, I will put them on the plan page tonight.
malika: I join online, the train from Leeds is too late for me.
anora: Perfect, thank you all.`),
  talk('leadership', 11.4, `
bahrom: The hall sent the contract. The second half, 1,300 EUR, is due on {+12}.
anora: Is cleaning included?
bahrom: Yes, cleaning and two staff at the door. Not included: the courtyard and the piano.
jahon: Do we need the courtyard at all?
bahrom: For the plov, yes. Inside we may only warm up food.
anora: Then please ask for the permit now, it takes four weeks.`, 2),
  talk('leadership', 9.1, `
anora: Call with the second sponsor went well. They want a stand of 3 by 3 metres and their logo on the tickets.
malika: What do they pay?
anora: 1,500 EUR, maybe 1,800 if they may give a short talk.
bahrom: A talk of ten minutes before the concert is fine for me.
jahon: Please no video, the projector in hall 2 is broken.
anora: Good point, I will tell them. Answer expected by {+7}.`, 3),
  talk('leadership', 6.3, `
jahon: The website was down from 02:10 to 02:40 last night. The certificate had not renewed. Fixed, and there is an alarm now.
anora: Did anyone notice?
jahon: Two members wrote to info@. Sardor answered them.
anora: Thanks for the quick fix.`),
  talk('leadership', 4.2, `
malika: The UK team would pay 400 GBP of the artist budget if two of our members play on stage.
bahrom: That works. Who are they?
malika: Sevara plays the dutar and Daler sings. They need 15 minutes and one microphone each.
anora: Agreed from my side. Malika, please confirm in writing by {+4}.
malika: Will do.`),
  talk('leadership', 1.6, `
anora: Ticket price: 12 or 15 EUR? We have to decide this week.
bahrom: With 15 we cover the light show even without the sponsor.
malika: Students in Leeds would not travel and pay 15. 12 for members, 15 for guests?
jahon: Two prices are easy in the ticket system.
anora: I like that. 12 for members, 15 for guests. Any objection until tomorrow evening?
bahrom: None.`, 2),
  talk('leadership', 0.4, `
bahrom: The permit office wants a site plan of the courtyard. Does anyone have one?
jahon: The hall has a PDF, I ask them today.
anora: Please also ask about the piano, 80 EUR is too much for one evening.`),
  talk('uk', 12.5, `
malika: Kamola, how did the tea evening go?
kamola: 43 people came, 51 had signed up. We spent 148 GBP.
malika: That is a very good number for November.
kamola: People asked for a film night in January.
malika: Put it in the plan, please. Leeds or Glasgow?
kamola: Leeds, the room there is free.`),
  talk('uk', 8.7, `
kamola: The welcome booklet has a mistake on page 4, the old address of the office.
malika: How many are printed?
kamola: All 200. A new print costs 95 GBP.
malika: Then we print again, but take the money from events. Printing is already over.
anora: Fine for me. Please note it on the budget page.`),
  talk('uk', 5.5, `
malika: London still has no regional contact. 121 members and nobody to write to.
kamola: I asked three people. One said maybe, after the exams.
anora: Could Sevara cover London online for two months?
malika: I will ask her this week.`),
  talk('uk', 2.2, `
kamola: Formal dinner: the college offers {+52} for 78 guests at 28 GBP each.
malika: That is 2,184 GBP. We need a decision of the leadership for that.
anora: Send me one page with costs and what guests pay themselves.
kamola: You get it by {+2}.`),
  talk('members', 13.0, `
nilufar: Hi all, does anyone know a good dentist in Munich who speaks English?
otabek: Not in Munich, but look for the list of your insurance, it has a language filter.
madina: My cousin goes to one near Sendlinger Tor, I will ask for the name.
nilufar: Thank you, that would be great!`),
  talk('members', 11.8, `
otabek: Has anyone extended the residence permit in Aachen lately? How long did it take?
sardor: In Cologne it was seven weeks. Apply early.
otabek: My permit ends in ten weeks.
bahrom: Then send the application today. Ask for the confirmation letter, with it you may stay until the decision.
otabek: Rahmat, that helps a lot.`),
  talk('members', 10.1, `
madina: Berlin people: board games on Friday at 18:30 in the Teehaus Beispiel. The member card gives 15 percent.
nilufar: Have fun, I wish I lived closer!
otabek: Next time I am in Berlin for sure.
madina: We are nine so far. Tell me if you come, the table has twelve seats.`),
  talk('members', 8.3, `
umida: Hello! I am new here, I started my master in Berlin in October.
madina: Welcome Umida! What do you study?
umida: Data science. I am still looking for a room, at the moment I sleep at a friend's place.
madina: Read the page Housing help first, then write to me. I know two shared flats that look for people.
bahrom: Welcome! Please fill in your details in the app, then you get the member card.
umida: Thank you, I will do it at the weekend.`),
  talk('members', 6.9, `
otabek: Assalomu alaykum! Mashg'ulotlar uchun nemis tili kursi haqida kim biladi?
nilufar: Sprachschule Test bizga birinchi oyni bepul beradi. Online ham bor.
otabek: Zo'r, a'zolik kartasi kerakmi?
nilufar: Ha, kartani ko'rsatish kerak.`),
  talk('members', 4.8, `
anora: Dear members, the Spring Festival is on {+88} in Berlin. We look for 25 volunteers: door, kitchen, stage, children's corner.
nilufar: I take the kitchen.
madina: Door for me, please.
otabek: I can help with the stage, I have done sound before.
umida: Can new members help too?
anora: Of course! Write your name and the area to Bahrom until {+14}.`),
  talk('members', 3.1, `
nilufar: Is there a train discount for groups to Berlin?
otabek: From six people on it gets cheaper, if you book the same train.
nilufar: Then let us collect names from Munich. So far: me and two friends.
bahrom: Volunteers get the trip refunded, up to 80 EUR. Guests do not.`),
  talk('members', 0.8, `
madina: The Teehaus is closed between {+3} and {+9}. Board games move to my place.
umida: Can I bring a cake?
madina: Always!`),
  talk('ukMembers', 12.1, `
sevara: Has anybody used the mentoring programme? Is it worth it?
daler: Yes, my mentor helped me with my first essay. We met every second Thursday.
kamola: Five people are waiting at the moment, new pairs are made on the first of the month.
sevara: Then I sign up today.`),
  talk('ukMembers', 9.6, `
daler: Ceilidh in Glasgow on Saturday, tickets are 6 GBP. Who comes?
sevara: Too far for me this time.
kamola: Take pictures for the newsletter, please!
daler: Will do. We are seven people.`),
  talk('ukMembers', 7.4, `
sevara: How many hours may I work during term? My employer offers 24.
daler: I think 20 is the limit.
malika: For most degree students it is 20 hours a week in term. Check your visa and ask the international office before you sign.
sevara: Then I say no to the extra shift. Thanks!`),
  talk('ukMembers', 3.6, `
kamola: Film night in Leeds on {+26}, 18:00, room 2.14 of the student union. Free entry. Which film?
sevara: Something Uzbek with English subtitles!
daler: And popcorn, please.
kamola: Send me titles until {+5}, then we vote.`),
  talk('ukMembers', 1.1, `
daler: Doctor registration: which papers did you need?
sevara: Passport, proof of address and the letter from the university. It took ten minutes.
daler: Perfect, thank you.`),
  talk('it', 12.8, `
jahon: Digital member card: I would start with a page that shows name, number and a code that changes every minute.
sardor: So a screenshot is useless after a minute. Good.
jahon: The shop scans it and sees yes or no, nothing else.
sardor: I can build the check page this week.
anora: Please keep it simple enough for an old phone.`),
  talk('it', 9.9, `
sardor: Backup test done. Restoring the member database took 11 minutes.
jahon: And the uploads?
sardor: 24 minutes, 6 GB. Both complete, I compared the counts.
jahon: Write it down in the task and close it.`),
  talk('it', 6.2, `
jahon: Why did the certificate not renew?
sardor: The renewal job ran, but the web server was never reloaded, so it kept the old one.
jahon: Then the job has to reload it and we need an alarm 14 days before the end.
sardor: Both are in since this morning.`),
  talk('it', 3.3, `
sardor: Three officers still have no two-step sign-in: two in Operations, one in the UK.
jahon: Remind them once. After {+6} the account is locked until they set it up.
sardor: Message is out.`),
  talk('it', 0.6, `
jahon: The member card prototype has to be ready by {+10}. What is missing?
sardor: The offline case. Without network the code cannot be checked.
jahon: Then show the last check time and let the shop decide.
sardor: Fine, two more days.`),
  talk('events', 12.4, `
bahrom: This group is for the Spring Festival only. Plan and budget are on the page Spring Festival plan.
nilufar: I take food. First idea: plov, samsa, a vegetarian table and tea.
madina: I take sound, light and printing.
kamola: I bring the artists, one group from Berlin and two people from the UK.
bahrom: Great team.`),
  talk('events', 10.6, `
nilufar: The caterer wants 6.80 EUR per person for plov and salad. For 350 people that is 2,380 EUR.
bahrom: We have 2,300 for food.
nilufar: I can get him to 6.50 if we order before {+15}.
bahrom: 2,275 then, that fits. Please get it in writing.
sevara: Is there something for vegetarians?
nilufar: Yes, pumpkin samsa and salads, 60 portions.`),
  talk('events', 7.8, `
madina: Two offers for sound and light. A: 1,450 EUR with two technicians. B: 1,100 EUR, but we set it up ourselves.
kamola: The band needs a technician. Please take A.
bahrom: A is in the budget. Agreed?
nilufar: Yes.
madina: Then I sign offer A on {+3}.`),
  talk('events', 5.1, `
kamola: Programme draft: 16:00 doors, 17:00 opening, 17:20 dutar and songs from the UK, 18:00 dinner, 19:30 band, 22:00 end.
sevara: 15 minutes are enough for us. One chair without arms, please.
bahrom: The hall has to be empty at 23:00, so 22:00 is right.
nilufar: Dinner for 350 people needs 75 minutes, not less.
kamola: Then the band starts at 19:45.`),
  talk('events', 2.7, `
madina: Poster draft is ready. German and Uzbek, A3.
bahrom: The date is wrong, it says Friday.
madina: Oops, fixed. New version tonight.
nilufar: Please add the ticket prices as soon as they are fixed.`),
  talk('events', 0.3, `
bahrom: Volunteers so far: 14 of 25. Kitchen is full, the children's corner has nobody.
sevara: I can ask two friends in Berlin.
madina: I ask in the members group again.
bahrom: Thanks. List closes on {+14}.`),
];

/** Everyday lines that fill the two weeks between the talks, so a search has something to look past. */
const EVERYDAY: Readonly<Record<ChatKey, readonly string[]>> = {
  leadership: ['anora: Reminder, the minutes of Monday are on the notes page.', 'jahon: On the train until 15:00, answers later.', 'bahrom: Two new membership requests today.', 'malika: Quarter report comes at the end of the week.'],
  uk: ['kamola: Newsletter went out to 223 people.', 'malika: I am away tomorrow, Kamola covers.', 'kamola: Room 2.14 is confirmed.', 'malika: Receipts, please, before Friday.'],
  members: ['madina: Good morning from a rainy Berlin.', 'otabek: The library in Aachen is open until midnight now.', 'nilufar: Found a cheap bike in Munich, 60 EUR, write me if you need one.', 'bahrom: Member cards of last week are in the mail.', 'otabek: Exam passed!'],
  ukMembers: ['sevara: First snow in Leeds!', 'daler: The bus strike in Glasgow ends tomorrow.', 'kamola: Newsletter is out, tell me what you miss.', 'sevara: Selling two textbooks for statistics.'],
  it: ['sardor: Updates installed on the web server.', 'jahon: Reviewed, looks good.', 'sardor: Disk is at 61 percent, no action needed.', 'jahon: Off tomorrow, call me if something burns.'],
  events: ['bahrom: Hall visit was fine, pictures follow.', 'nilufar: Tasting on Saturday, who is hungry?', 'madina: The printer needs the file four days before.', 'kamola: The band confirmed the time.'],
};

export function labTalks(): Talk[] {
  const daily = (Object.keys(EVERYDAY) as ChatKey[]).flatMap((chat) =>
    Array.from({ length: 28 }, (_, at): Talk => ({ chat, daysAgo: 13.7 - at * 0.48, lines: [EVERYDAY[chat][at % EVERYDAY[chat].length]!] })),
  );
  return [...TALKS, ...daily].sort((a, b) => b.daysAgo - a.daysAgo);
}
