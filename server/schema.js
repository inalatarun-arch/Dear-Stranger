// Database schema. Written for SQLite; also valid on Cloudflare D1.
//
// PRIVACY NOTE, read before adding a column.
// tests/privacy.test.js pins the exact set of columns below. Adding a column that
// could identify a person or link activity across letters must be a conscious
// decision: the test will fail until the allow-list in that test is changed too.

export const SCHEMA_VERSION = 1;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS categories(
  slug TEXT PRIMARY KEY, label TEXT NOT NULL, blurb TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'yellow', sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS collections(
  slug TEXT PRIMARY KEY, title TEXT NOT NULL, blurb TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'pink', categories TEXT NOT NULL DEFAULT '[]',
  keywords TEXT NOT NULL DEFAULT '[]', sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);

-- Public letters. author_hash is SHA-256 of a random per-letter token that only the
-- writer's browser knows; it is never returned by any API and cannot be linked to
-- any other letter, response, or library.
CREATE TABLE IF NOT EXISTS letters(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('published','held','sealed','removed')),
  responses_enabled INTEGER NOT NULL DEFAULT 1,
  allow_feature INTEGER NOT NULL DEFAULT 1,
  care INTEGER NOT NULL DEFAULT 0,
  echo_of TEXT,
  echo_root TEXT,
  author_hash TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  published_day TEXT NOT NULL,
  release_day TEXT,
  pub_order INTEGER,
  hold_reason TEXT NOT NULL DEFAULT '',
  demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS letters_pub ON letters(status, pub_order DESC);
CREATE INDEX IF NOT EXISTS letters_cat ON letters(category, status, pub_order DESC);
CREATE INDEX IF NOT EXISTS letters_root ON letters(echo_root);
CREATE INDEX IF NOT EXISTS letters_hash ON letters(content_hash);
CREATE INDEX IF NOT EXISTS letters_release ON letters(status, release_day);

-- Letters an administrator has picked as good candidates for Letter of the Day. Letter ids only:
-- nothing about who wrote or who read them.
CREATE TABLE IF NOT EXISTS curated(letter_id TEXT PRIMARY KEY, added_day TEXT NOT NULL) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS letters_curated_ad AFTER DELETE ON letters BEGIN
  DELETE FROM curated WHERE letter_id = old.id;
END;

-- A single counter per letter, shown only to the letter's author. There is no row per read,
-- no timestamp, and nothing about the reader: not an IP, not a bucket, not which letters they read.
CREATE TABLE IF NOT EXISTS letter_reads(letter_id TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS letters_reads_ad AFTER DELETE ON letters BEGIN
  DELETE FROM letter_reads WHERE letter_id = old.id;
END;

CREATE TABLE IF NOT EXISTS responses(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  letter_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('quick','text')),
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('published','held','removed')),
  author_hash TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  published_day TEXT NOT NULL,
  hold_reason TEXT NOT NULL DEFAULT '',
  demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS responses_letter ON responses(letter_id, status, seq);

-- Reports carry no reporter identity at all.
CREATE TABLE IF NOT EXISTS reports(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL CHECK (target_type IN ('letter','response')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_day TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed','actioned'))
);
CREATE INDEX IF NOT EXISTS reports_target ON reports(target_type, target_id, status);

-- Client-side-encrypted private library. The server stores ciphertext and the
-- SHA-256 of an unguessable bearer token. It never sees the key or the plaintext.
CREATE TABLE IF NOT EXISTS library(
  auth_hash TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  blob TEXT NOT NULL,
  updated_day TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily(day TEXT PRIMARY KEY, letter_id TEXT NOT NULL);

-- Abuse limiter: bucket is an HMAC under a key that rotates daily, so buckets from
-- different days cannot be linked and the raw IP address is never stored.
CREATE TABLE IF NOT EXISTS ratelimit(
  bucket TEXT NOT NULL, win INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(bucket, win)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS pow_used(id TEXT PRIMARY KEY, exp INTEGER NOT NULL) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS admin_audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT ''
);

CREATE VIRTUAL TABLE IF NOT EXISTS letters_fts USING fts5(
  title, body, content='letters', content_rowid='seq', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS letters_ai AFTER INSERT ON letters BEGIN
  INSERT INTO letters_fts(rowid, title, body) VALUES (new.seq, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS letters_ad AFTER DELETE ON letters BEGIN
  INSERT INTO letters_fts(letters_fts, rowid, title, body) VALUES ('delete', old.seq, old.title, old.body);
END;
CREATE TRIGGER IF NOT EXISTS letters_au AFTER UPDATE OF title, body ON letters BEGIN
  INSERT INTO letters_fts(letters_fts, rowid, title, body) VALUES ('delete', old.seq, old.title, old.body);
  INSERT INTO letters_fts(rowid, title, body) VALUES (new.seq, new.title, new.body);
END;
`;

export const DEFAULT_SETTINGS = {
  pow_bits: 14,
  min_letter_chars: 40,
  max_letter_chars: 12000,
  max_title_chars: 120,
  max_response_chars: 800,
  hold_links: 1,
  auto_hold_reports: 2,
  blocked_terms: '',
  max_capsule_years: 5,
  rl_letter_hour: 3,
  rl_letter_day: 8,
  rl_response_hour: 12,
  rl_report_hour: 10,
  rl_library_hour: 120,
  rl_library_create_day: 6,
  rl_challenge_hour: 200,
  max_libraries: 50000,
  show_example_labels: 1,
};

export const DEFAULT_CATEGORIES = [
  ['love', 'Love', 'Warm, complicated, ongoing.', 'pink'],
  ['heartbreak', 'Heartbreak', 'The ache after.', 'blue'],
  ['family', 'Family', 'The people we were handed.', 'yellow'],
  ['loneliness', 'Loneliness', 'Quiet rooms and long evenings.', 'blue'],
  ['gratitude', 'Gratitude', 'Thank-yous that never got sent.', 'green'],
  ['hope', 'Hope', 'Something better, maybe soon.', 'green'],
  ['anger', 'Anger', 'Allowed. It needs somewhere to go.', 'orange'],
  ['unsent', 'Unsent', 'Written to someone who will never read it.', 'pink'],
  ['other', 'Other', 'Anything that does not fit a box.', 'purple'],
];

// "Something lighter" draws only from these, and never from letters flagged for care.
export const LIGHT_CATEGORIES = ['gratitude', 'hope', 'love'];

export const DEFAULT_COLLECTIONS = [
  ['never-said', 'Things we never said', 'Words that stayed in the throat.', 'pink', ['unsent'], ['never said', 'didn’t say', 'wish i had said', 'should have told']],
  ['people-we-miss', 'People we miss', 'Some absences have a shape.', 'blue', ['family', 'loneliness', 'heartbreak'], ['miss you', 'i miss', 'missing']],
  ['small-things', 'Small things that matter', 'A kindness, a cup of tea, a held door.', 'green', ['gratitude', 'hope'], ['kindness', 'small thing', 'thank you', 'noticed']],
];

export const QUICK_RESPONSES = ['I hear you.', 'Sending warmth.', 'A little hope.', 'I relate.'];

export const REPORT_REASONS = [
  ['harassment', 'Targets or harasses someone'],
  ['personal_info', 'Shares personal information'],
  ['threat', 'Threatens harm'],
  ['self_harm', 'Encourages self-harm, or someone may be in danger'],
  ['hate', 'Hate speech'],
  ['spam', 'Spam or a scam'],
  ['exploitative', 'Sexual or exploitative content'],
  ['other', 'Something else'],
];
// A single report of these is enough to hold content for review.
export const SEVERE_REASONS = new Set(['threat', 'personal_info', 'exploitative', 'self_harm']);

export const CRISIS_RESOURCES = {
  intro:
    'Dear Stranger is not a counselling or emergency service, and nobody here can respond to what people write. If you are in danger, contact your local emergency number.',
  items: [
    { region: 'Anywhere', name: 'Find a Helpline', detail: 'A directory of free, verified helplines in more than 130 countries.', url: 'https://findahelpline.com' },
    { region: 'India', name: 'Tele-MANAS', detail: 'Call 14416 or 1-800-891-4416. Free, 24/7, many languages.' },
    { region: 'United States', name: '988 Suicide & Crisis Lifeline', detail: 'Call or text 988.' },
    { region: 'UK & Ireland', name: 'Samaritans', detail: 'Call 116 123. Free, 24/7.' },
  ],
};
