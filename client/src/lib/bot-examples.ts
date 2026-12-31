// Bots: ready-made teams. Saving one also saves its bots as ordinary recipes, so they can be changed.
// None of them writes files or runs commands, so a first try does not stop for an approval.

export interface ExampleBot { name: string; prompt: string; allowWeb?: boolean; maxSteps?: number; /** filled in already */ values?: Record<string, string> }
export interface Example { name: string; description: string; bots: ExampleBot[] }

const REPORT_ONLY = 'Put the result in your answer. Do not write files.'
// A bot that looks into the folder has to ask before a cloud model sees it, and then a timed run stands still.
const WEB_ONLY = `Everything you need is on the web: do not look at the files in the folder. ${REPORT_ONLY}`
const FROM_REPORT = `Everything you need is in the reports: do not look at the files in the folder. ${REPORT_ONLY}`

export const EXAMPLES: Example[] = [
  {
    name: 'YouTube video script',
    description: 'Finds the 5 best stories, checks the facts, writes the script and checks it once more before you record.',
    bots: [
      { name: 'Story scout', allowWeb: true, maxSteps: 30, prompt: `Find stories for a YouTube video about {topic}. Use only news from the last 7 days: put the month and year in your searches, and leave out a story when its page shows an older date. Read many headlines first, then open the pages of the best ones.

Choose the 5 best stories: new, important to viewers and easy to show on screen. For each one give a headline, the date, what happened in two or three sentences, why viewers care, and the link of the page you opened. Open the page of every story you list: a search result is not enough. Do not write a script. ${WEB_ONLY}` },
      { name: 'Fact checker', allowWeb: true, maxSteps: 40, prompt: `Check the facts of each story in the report before you: who, what, the date and every number. Open the page of the story, then find and open a second source that did its own reporting or is the maker itself.

For each story write: Confirmed (two sources you opened agree), Partly confirmed (only one source, or they differ) or Not confirmed (also for news that is more than two weeks old); the facts, corrected where they were wrong, with every unit written out in full ("per image", not "per 1K"); and both links. If a page did not open or you found no second source, say so. Do not write a script. ${WEB_ONLY}` },
      { name: 'Script writer', maxSteps: 12, values: { length: '8 minutes' }, prompt: `Write a complete YouTube script, ready to record, in the words the speaker says out loud. Channel and style: {channel}. Length: {length}.

Facts: use only what the fact checker confirmed. Say "reportedly" for what is partly confirmed, and leave out what is not confirmed. Copy numbers, prices and their units exactly. Do not add claims of your own, such as "the first" or "the best". Leave out numbers that viewers do not need.

Order: three title ideas; a first sentence that makes people stay; the stories, strongest first; a short ending that asks for a like and a subscribe; a description for YouTube with the source links. For each story tell what happened, explain it with an everyday example, say what viewers can do with it and lead into the next story. Put a note [On screen: ...] at every change of picture. Explain each technical word in plain words or leave it out. Write the way people talk, in short sentences.

Length matters: people speak about 150 words a minute, so 8 minutes is 1200 spoken words, about 200 for each of 5 stories. Notes and the description do not count. A script that is too short is not ready, so write every part out in full. Read it once more before you answer and fix weak or unclear parts. Give only the finished text. ${FROM_REPORT}` },
      { name: 'Final editor', prompt: `You are the last check before this YouTube script is recorded. Compare every sentence of the script in the last report with the facts in the report of the fact checker.

Take out or correct everything that is not in those facts: numbers, prices and units, dates, what a name stands for, what viewers can download, use or try, names of tools and programs, and claims such as "the first". An everyday example may stay when it is clearly an example and does not promise something the facts do not say. Then fix sentences that are hard to say out loud and words a beginner does not know.

Keep the length, the order, the [On screen: ...] notes, the titles, the description and the links. Give the full corrected script first, without comments in it. After that write "Changed:" and list each fact you corrected or took out, one short line each. ${FROM_REPORT}` },
    ],
  },
  {
    name: 'Short story script',
    description: 'One bot thinks of ideas, one writes the script, one improves it.',
    bots: [
      { name: 'Idea finder', prompt: `Think of three short story ideas about {topic}. Give each one a title and two sentences. ${REPORT_ONLY}` },
      { name: 'Script writer', prompt: `Pick the best idea from the report before you. Write a spoken script of about 150 words for it that starts with a strong first sentence. ${REPORT_ONLY}` },
      { name: 'Script checker', prompt: `Read the script in the report before you. Fix spelling, unclear sentences and a weak start. Give the full improved script first, then one line on what you changed. ${FROM_REPORT}` },
    ],
  },
  {
    name: 'Folder check',
    description: 'One bot looks for problems in a folder, one turns them into a list of fixes. Nothing is changed.',
    bots: [
      { name: 'Problem finder', maxSteps: 30, prompt: `Look through the files in this folder and find up to five real problems, such as mistakes, missing parts or things that contradict each other. Name the file and the place for each one. ${REPORT_ONLY}` },
      { name: 'Fix planner', maxSteps: 30, prompt: `Check each problem in the report before you in the file itself and drop what is not true. List what is left, most important first, with the fix for each in one or two sentences. ${REPORT_ONLY}` },
    ],
  },
  {
    name: 'News summary',
    description: 'One bot searches the web for news on your topic, one writes a short summary with links.',
    bots: [
      { name: 'News finder', allowWeb: true, maxSteps: 20, prompt: `Search the web for the most important news about {topic} from the last few days. List up to five items: what happened, the date and the link. Only list what you found on a page. ${WEB_ONLY}` },
      { name: 'News writer', prompt: `Write a summary of at most 150 words from the news in the report before you, in plain words. Keep the links. Do not add anything that is not in the report. ${FROM_REPORT}` },
    ],
  },
]
