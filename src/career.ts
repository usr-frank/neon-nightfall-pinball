/**
 * Career layer: persistent goals beyond the high score.
 *
 * The best-loved pinball video games gave players a reason to come back after a three-ball game over: Space Cadet's
 * nine-rank promotion ladder, Pokémon Pinball's saved Pokédex. Here that is:
 * - CLEARANCE: nine ranks earned with REP, from LURKER to ROOT. REP comes from score (1 per 1,000), first-time
 *   exploits and the daily mission, and promotions can happen mid-game.
 * - EXPLOITS.DB: a collection of feats, shown as ??? until found, saved forever.
 * - DAILY MISSION: one goal per calendar day (the same for everyone on that date), with a streak for consecutive days.
 *
 * DOM-free: storage and the clock are injected, so it runs headless in the tests.
 */
import type { GameStats } from './table';

/** Everything the career layer may look at during or after a game. */
export interface CareerStats extends GameStats { score: number; over: boolean }

export interface Rank { name: string; rep: number }
export const RANKS: Rank[] = [
  { name: 'LURKER', rep: 0 },
  { name: 'SCRIPT KIDDIE', rep: 100 },
  { name: 'PHREAKER', rep: 300 },
  { name: 'PACKET SNIFFER', rep: 700 },
  { name: 'CRACKER', rep: 1500 },
  { name: 'NETRUNNER', rep: 3000 },
  { name: 'ELITE', rep: 5500 },
  { name: 'SYSOP', rep: 9000 },
  { name: 'ROOT', rep: 14000 },
];

export interface Exploit { id: string; name: string; hint: string; rep: number; test: (s: CareerStats) => boolean }
export const EXPLOITS: Exploit[] = [
  { id: 'www', name: 'WORLD WIDE WEB', hint: 'Light all three W lanes', rep: 25, test: (s) => s.wwwSets >= 1 },
  { id: 'skill', name: 'SKILL SHOT', hint: 'Release the plunger in the green band', rep: 50, test: (s) => s.skills >= 1 },
  { id: 'overclock', name: 'DIAL-UP OVERCLOCK', hint: 'Chain 8 quick hits', rep: 50, test: (s) => s.overclocks >= 1 },
  { id: 'warp', name: 'HYPERLINK', hint: 'Warp to the Mainframe', rep: 50, test: (s) => s.warps >= 1 },
  { id: 'dual', name: 'CALL WAITING', hint: 'Keep one ball alive long enough for DUAL LINK', rep: 75, test: (s) => s.duals >= 1 },
  { id: 'breach', name: 'FIREWALL BREACH', hint: 'Crack the CORE three times', rep: 50, test: (s) => s.breaches >= 1 },
  { id: 'lock', name: 'MEMORY LOCK', hint: 'Lock a ball in the scoop', rep: 50, test: (s) => s.locks >= 1 },
  { id: 'cache', name: 'CACHE HIT', hint: 'Collect the Mainframe jackpot', rep: 75, test: (s) => s.cacheJackpots >= 1 },
  { id: 'chain5', name: 'DAISY CHAIN', hint: 'Make a x5 shot chain', rep: 75, test: (s) => s.maxChain >= 5 },
  { id: 'replay', name: 'FREE CREDIT', hint: 'Earn a replay', rep: 75, test: (s) => s.replays >= 1 },
  { id: 'mb', name: 'OVERCLOCK MULTIBALL', hint: 'Lock three balls', rep: 100, test: (s) => s.multiballs >= 1 },
  { id: 'warp3', name: 'FREQUENT FLYER', hint: 'Warp 3 times in one game', rep: 100, test: (s) => s.warps >= 3 },
  { id: 'mult8', name: 'MAX BANDWIDTH', hint: 'Reach the x8 multiplier', rep: 100, test: (s) => s.maxStreak >= 8 },
  { id: 'super', name: 'SUPER JACKPOT', hint: 'All three jackpots, then the CORE', rep: 150, test: (s) => s.supers >= 1 },
  { id: 'score100k', name: 'SIX FIGURES', hint: 'Score 100,000 in one game', rep: 150, test: (s) => s.score >= 100000 },
  { id: 'root', name: 'ROOT ACCESS', hint: 'Earn all three ROOT keys', rep: 250, test: (s) => s.roots >= 1 },
  { id: 'score500k', name: 'HALF A MEG', hint: 'Score 500,000 in one game', rep: 300, test: (s) => s.score >= 500000 },
  { id: 'tilt', name: 'SLAMMED', hint: 'Shake the machine too hard', rep: 10, test: (s) => s.tilts >= 1 },
  { id: 'over', name: 'CARRIER LOST', hint: 'Finish a game', rep: 10, test: (s) => s.over },
];

export interface Mission { id: string; text: string; test: (s: CareerStats) => boolean }
export const MISSIONS: Mission[] = [
  { id: 'chain4', text: 'Make a x4 shot chain', test: (s) => s.maxChain >= 4 },
  { id: 'warp2', text: 'Warp twice in one game', test: (s) => s.warps >= 2 },
  { id: 'score50k', text: 'Score 50,000', test: (s) => s.score >= 50000 },
  { id: 'breach2', text: 'Breach the CORE twice', test: (s) => s.breaches >= 2 },
  { id: 'bump60', text: 'Hit 60 bumpers in one game', test: (s) => s.bumpers >= 60 },
  { id: 'skill', text: 'Land a skill shot', test: (s) => s.skills >= 1 },
  { id: 'mb', text: 'Start OVERCLOCK MULTIBALL', test: (s) => s.multiballs >= 1 },
  { id: 'www3', text: 'Light the WWW lanes 3 times', test: (s) => s.wwwSets >= 3 },
  { id: 'cache', text: 'Collect a CACHE jackpot', test: (s) => s.cacheJackpots >= 1 },
  { id: 'oc2', text: 'Get DIAL-UP OVERCLOCK twice', test: (s) => s.overclocks >= 2 },
  { id: 'mult5', text: 'Reach the x5 multiplier', test: (s) => s.maxStreak >= 5 },
  { id: 'lock2', text: 'Lock two balls in one game', test: (s) => s.locks >= 2 },
];
export const DAILY_REP = 150;
export const SCORE_PER_REP = 1000;

export interface CareerData {
  v: 1;
  rep: number;
  games: number;
  found: Record<string, string>; // exploit id -> date found
  dailyDone: string; // date the daily mission was last completed
  streak: number; // consecutive days with the daily mission done
}

/** Something to announce on the DMD. */
export interface CareerEvent { kind: 'exploit' | 'daily' | 'rank'; text: string; rep: number }

export interface GameSummary { scoreRep: number; totalRep: number; found: string[]; daily: boolean; rankBefore: number; rankAfter: number }

/** Day number since the epoch for a local date string YYYY-MM-DD. */
const dayNum = (d: string): number => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000);
export const localDate = (now = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

export class Career {
  data: CareerData;
  private gameRep = 0;
  private gameFound: string[] = [];
  private gameDaily = false;
  private rankAtStart = 0;

  constructor(load: () => string | null, private save: (s: string) => void, private today: () => string = () => localDate()) {
    this.data = { v: 1, rep: 0, games: 0, found: {}, dailyDone: '', streak: 0 };
    try {
      const d = JSON.parse(load() ?? 'null');
      if (d && d.v === 1) {
        this.data.rep = Math.max(0, Number(d.rep) || 0);
        this.data.games = Math.max(0, Number(d.games) || 0);
        if (d.found && typeof d.found === 'object') {
          for (const e of EXPLOITS) if (typeof d.found[e.id] === 'string') this.data.found[e.id] = d.found[e.id];
        }
        this.data.dailyDone = typeof d.dailyDone === 'string' ? d.dailyDone : '';
        this.data.streak = Math.max(0, Number(d.streak) || 0);
      }
    } catch { /* corrupt save: start a fresh career */ }
  }

  get rankIndex(): number {
    let i = 0;
    while (i + 1 < RANKS.length && this.data.rep >= RANKS[i + 1].rep) i++;
    return i;
  }
  get rank(): Rank { return RANKS[this.rankIndex]; }
  get next(): Rank | null { return RANKS[this.rankIndex + 1] ?? null; }
  /** 0..1 progress from the current rank to the next (1 at the top rank). */
  get progress(): number {
    const n = this.next;
    if (!n) return 1;
    return (this.data.rep - this.rank.rep) / (n.rep - this.rank.rep);
  }
  get foundCount(): number { return Object.keys(this.data.found).length; }

  /** Today's mission: picked from the date, so it is the same for every player on that day. */
  get mission(): Mission {
    const d = dayNum(this.today());
    return MISSIONS[((d * 7919) % MISSIONS.length + MISSIONS.length) % MISSIONS.length];
  }
  get dailyDoneToday(): boolean { return this.data.dailyDone === this.today(); }
  /** The streak still counts if the last mission was done today or yesterday. */
  get streak(): number {
    if (!this.data.dailyDone) return 0;
    return dayNum(this.today()) - dayNum(this.data.dailyDone) <= 1 ? this.data.streak : 0;
  }

  beginGame(): void {
    this.gameRep = 0;
    this.gameFound = [];
    this.gameDaily = false;
    this.rankAtStart = this.rankIndex;
  }

  /** Check the running game. Returns the things to announce (new exploits, the daily mission, promotions). */
  check(s: CareerStats): CareerEvent[] {
    const out: CareerEvent[] = [];
    const before = this.rankIndex;
    for (const e of EXPLOITS) {
      if (this.data.found[e.id] || !e.test(s)) continue;
      this.data.found[e.id] = this.today();
      this.data.rep += e.rep;
      this.gameRep += e.rep;
      this.gameFound.push(e.id);
      out.push({ kind: 'exploit', text: `EXPLOIT FOUND: ${e.name}`, rep: e.rep });
    }
    if (!this.dailyDoneToday && this.mission.test(s)) {
      const today = this.today();
      const prev = this.data.dailyDone;
      this.data.streak = prev && dayNum(today) - dayNum(prev) === 1 ? this.data.streak + 1 : 1;
      this.data.dailyDone = today;
      this.data.rep += DAILY_REP;
      this.gameRep += DAILY_REP;
      this.gameDaily = true;
      out.push({ kind: 'daily', text: `DAILY MISSION COMPLETE  +${DAILY_REP} REP`, rep: DAILY_REP });
    }
    if (this.rankIndex > before) out.push({ kind: 'rank', text: `PROMOTED: ${this.rank.name}`, rep: 0 });
    if (out.length) this.persist();
    return out;
  }

  /** Game over: bank the score as REP. Returns a summary for the game-over screen. */
  endGame(s: CareerStats): GameSummary {
    this.check({ ...s, over: true });
    const scoreRep = Math.floor(s.score / SCORE_PER_REP);
    this.data.rep += scoreRep;
    this.data.games++;
    this.persist();
    return {
      scoreRep, totalRep: scoreRep + this.gameRep, found: [...this.gameFound], daily: this.gameDaily,
      rankBefore: this.rankAtStart, rankAfter: this.rankIndex,
    };
  }

  private persist(): void {
    try { this.save(JSON.stringify(this.data)); } catch { /* storage full / disabled: keep playing */ }
  }
}
