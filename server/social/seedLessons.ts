/**
 * Search lessons for tickers that the user's Hermes agent tested on real searches
 * (skills twitter-stock-research, reddit-stock-research, stock-research-parallel-pipeline,
 * read 2026-12-19). Only the search lessons are here: query words, noise patterns, and thin
 * sources. The stock facts in those skills are old, so they are not here.
 *
 * These are in git, so they are the same for every user. Learned lessons go to the data folder.
 */
export interface SeedLesson {
  text: string;
  queries: string[];
}

export const SEED_LESSONS: Readonly<Record<string, readonly SeedLesson[]>> = {
  LITE: [{ text: '"lite" is a common word: search the company name. Reddit is thin and event-driven.', queries: ['Lumentum stock'] }],
  CVNA: [{ text: 'Reddit is mostly customer complaints in r/Carvana, not investor talk. X is about 40% bot promo.', queries: [] }],
  LMND: [{ text: 'X has a follower-farm cartel that posts "I made $80,000" templates. Reddit investor signal is near zero.', queries: [] }],
  CRM: [{ text: 'CRM collides with customer-relationship software: search Salesforce. r/salesforce has practitioner threads.', queries: ['Salesforce stock'] }],
  ORA: [{ text: '"Kia ora" and gaming-PC noise drown the ticker: search the company name.', queries: ['Ormat Technologies'] }],
  CCL: [{ text: '"Carnival" collides with festivals and events. Reddit signal is near zero: rely on X.', queries: [] }],
  DLTR: [{ text: 'No retail-investor presence on Reddit. The company name is drowned by unrelated posts.', queries: [] }],
  GOOG: [{ text: 'Catalyst posts often tag only one share class: search both. r/ValueInvesting has the bear case.', queries: ['$GOOGL', 'Alphabet stock'] }],
  GOOGL: [{ text: 'Catalyst posts often tag only one share class: search both. r/ValueInvesting has the bear case.', queries: ['$GOOG', 'Alphabet stock'] }],
  UPST: [{ text: 'r/UpstartShareholder is the main Reddit source, mostly press-release cross-posts.', queries: ['Upstart Holdings'] }],
  CAH: [{ text: '$CAH is also a crypto meme token: search the company name.', queries: ['Cardinal Health stock'] }],
  ROOT: [{ text: '"root" is a common word: search with the insurance context.', queries: ['Root insurance stock'] }],
  IVZ: [{ text: 'IVZ also matches Invictus Energy (Australia): check that posts are about Invesco.', queries: ['Invesco stock'] }],
  TFC: [{ text: 'X is 80-95% bot spam for this ticker: lean on Reddit and news.', queries: [] }],
  TER: [{ text: 'X is 80-95% bot spam for this ticker: lean on Reddit and news.', queries: [] }],
  ABT: [{ text: '"Abbott" alone is mostly Texas Governor Greg Abbott on Reddit. Search the full company name and the product names. Exact Sciences (the debt) and Libre (the growth engine) carry the risk and catalyst posts.', queries: ['Abbott Laboratories Libre', 'Abbott Laboratories Exact Sciences'] }],
  DELL: [{ text: 'The newest X posts are almost all promo bots. Organic retail discussion is very thin.', queries: [] }],
};
