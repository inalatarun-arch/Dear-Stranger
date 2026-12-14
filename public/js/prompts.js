// Writing prompts. They are optional, they live on the writing screen, and nothing about which one you
// looked at or used is stored or sent. The prompt of the day is worked out from the date alone, so every
// device agrees without asking a server.

export const PROMPTS = [
  'What is something you wish you could tell your younger self?',
  'When did you last feel properly understood, and by whom?',
  'What do you miss that you rarely talk about?',
  'Which small moment would you like to live through once more?',
  'What did you learn the hard way?',
  'Is there someone you never thanked?',
  'What have you finally learned to let go of?',
  'Write to the person you were five years ago on an ordinary Tuesday.',
  'What do you still do because of someone who is no longer around?',
  'What would you say to a person you used to be close to?',
  'Which room or street still feels like home, and why?',
  'What did someone say to you years ago that you still carry?',
  'What are you pretending not to know?',
  'What would you tell a stranger who is having the same kind of week as you?',
  'Describe a kindness you received and never repaid.',
  'What are you proud of that nobody has noticed?',
  'What is the apology you owe, and to whom?',
  'What is the apology you are still waiting for?',
  'What would you do differently if nobody ever found out?',
  'Which smell or song takes you straight back to somewhere?',
  'Who changed the direction of your life without meaning to?',
  'What do you wish someone had told you earlier?',
  'What is something small that made today better?',
  'What are you afraid you will forget?',
  'Write down the thing you keep rehearsing in your head.',
  'What did you want to be, and how do you feel about it now?',
  'What is something you forgave, and what did it cost you?',
  'Which ordinary habit of yours would a stranger find odd?',
  'What would you say to someone who has just had your worst day?',
  'What is something you are waiting for?',
  'Who do you think of when you are alone at night?',
  'What has surprised you about getting older?',
  'What did your parents get right that you only noticed recently?',
  'Which decision are you still unsure you made correctly?',
  'What is the best thing a stranger ever did for you?',
  'What would you save if you had two minutes to leave?',
  'What do you want to be remembered for, even by one person?',
  'Describe a place you will probably never go back to.',
  'What is a truth you have only said out loud once?',
  'What would make tomorrow a little easier?',
  'Who deserves a letter from you that they will never get?',
  'What are you grateful for that is hard to explain?',
];

const DAY_MS = 86400_000;
const dayNumber = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/** Index of the prompt for a day. Stepping by 5 through 42 prompts means none repeats within 42 days. */
export const indexForDay = (day) => ((dayNumber(day) * 5) % PROMPTS.length + PROMPTS.length) % PROMPTS.length;
export const promptForDay = (day) => PROMPTS[indexForDay(day)];

/** The last n prompts, newest first, ending at `today`. */
export function archive(today, n = 30) {
  const base = dayNumber(today);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date((base - i) * DAY_MS).toISOString().slice(0, 10);
    return { day: d, text: promptForDay(d), index: indexForDay(d) };
  });
}

/** Another prompt, picked at random and never the one currently shown. */
export function anotherPrompt(currentIndex) {
  let i;
  do { i = crypto.getRandomValues(new Uint32Array(1))[0] % PROMPTS.length; } while (i === currentIndex && PROMPTS.length > 1);
  return { index: i, text: PROMPTS[i] };
}
