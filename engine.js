/* スマホ対局入力エンジン(ブラウザ/Node 共通。DOM・通信・保存に依存しない)。
 * Python の nishii_league/mobile_game.py・scoring.py・fu_calc.py の移植。Python 側が基準実装で、
 * tests/test_pwa_engine.py が同じ操作列で結果が一致することと、生成メモが既存の memo_parser で警告なく読めることを検査する。
 * 対局は「操作の列(events)」だけを保存し、状態は replay() で毎回作り直す(集計結果を保存しない)。 */
(function (root) {
"use strict";

class GameError extends Error {}
const fail = (m) => { throw new GameError(m); };
const isInt = (v) => Number.isInteger(v);

const START_POINTS = 25000, RIICHI_STICK = 1000, NOTEN_TOTAL = 3000;
const WINDS = ["E", "S", "W", "N"];
const WIND_KANJI = {E: "東", S: "南", W: "西", N: "北"};
const LEAGUES = {regular: "通常戦", exchange: "交流戦"};
const FORMATS = {hanchan: "半荘戦", tonpu: "東風戦"};
const LAST_WIND = {hanchan: "S", tonpu: "E"};
const WIN_FORMS = {riichi: "立直", dama: "門前ダマ", open: "副露"};
const AKA_LIMIT = 3, MAX_DORA = 20;
const DOUBLE_WIND_PAIR_FU = 4;      // 連風牌の雀頭は4符(利用者確定)

// 役表: [名前, 門前翻, 副露翻(null=副露不可), 役満, 限定(tsumo/ron/null), 立直必要, 風牌]  ← yaku_dict.YAKU と同一(テストで照合)
const YAKU_ROWS = [["立直", 1, null, 0, null, 0, 0], ["ダブル立直", 2, null, 0, null, 0, 0], ["一発", 1, null, 0, null, 1, 0], ["門前清自摸和", 1, null, 0, "tsumo", 0, 0], ["平和", 1, null, 0, null, 0, 0], ["七対子", 2, null, 0, null, 0, 0], ["断么九", 1, 1, 0, null, 0, 0], ["一盃口", 1, null, 0, null, 0, 0], ["二盃口", 3, null, 0, null, 0, 0], ["白", 1, 1, 0, null, 0, 0], ["発", 1, 1, 0, null, 0, 0], ["中", 1, 1, 0, null, 0, 0], ["東", 1, 1, 0, null, 0, 1], ["南", 1, 1, 0, null, 0, 1], ["西", 1, 1, 0, null, 0, 1], ["北", 1, 1, 0, null, 0, 1], ["三色同順", 2, 1, 0, null, 0, 0], ["一気通貫", 2, 1, 0, null, 0, 0], ["混全帯么九", 2, 1, 0, null, 0, 0], ["純全帯么九", 3, 2, 0, null, 0, 0], ["三色同刻", 2, 2, 0, null, 0, 0], ["対々和", 2, 2, 0, null, 0, 0], ["三暗刻", 2, 2, 0, null, 0, 0], ["三槓子", 2, 2, 0, null, 0, 0], ["混老頭", 2, 2, 0, null, 0, 0], ["小三元", 2, 2, 0, null, 0, 0], ["混一色", 3, 2, 0, null, 0, 0], ["清一色", 6, 5, 0, null, 0, 0], ["海底摸月", 1, 1, 0, "tsumo", 0, 0], ["河底撈魚", 1, 1, 0, "ron", 0, 0], ["嶺上開花", 1, 1, 0, "tsumo", 0, 0], ["槍槓", 1, 1, 0, "ron", 0, 0], ["国士無双", 13, null, 1, null, 0, 0], ["四暗刻", 13, null, 1, null, 0, 0], ["大三元", 13, 13, 1, null, 0, 0], ["字一色", 13, 13, 1, null, 0, 0], ["緑一色", 13, 13, 1, null, 0, 0], ["清老頭", 13, 13, 1, null, 0, 0], ["小四喜", 13, 13, 1, null, 0, 0], ["大四喜", 13, 13, 1, null, 0, 0], ["九蓮宝燈", 13, null, 1, null, 0, 0], ["四槓子", 13, 13, 1, null, 0, 0], ["天和", 13, null, 1, "tsumo", 0, 0], ["地和", 13, null, 1, "tsumo", 0, 0]];
const YAKU = {};
for (const r of YAKU_ROWS) YAKU[r[0]] = {name: r[0], closed: r[1], open: r[2], yakuman: !!r[3], winType: r[4], needsRiichi: !!r[5], wind: !!r[6]};
const RIICHI_YAKU = ["立直", "ダブル立直"];

// ---------------------------------------------------------------- 点数計算(scoring.calc_score)
const VALID_FU = [20, 25, 30, 40, 50, 60, 70, 80, 90, 100, 110];
const ceil100 = (x) => Math.ceil(x / 100) * 100;
const LEVEL_LABELS = {normal: "", mangan: "満貫", haneman: "跳満", baiman: "倍満", sanbaiman: "三倍満", kazoe_yakuman: "数え役満", yakuman: "役満"};

function calcScore({dealer, win, han, fu, honba, yakuman}) {
  honba = honba || 0; yakuman = yakuman || 0;
  if (!isInt(yakuman) || yakuman < 0 || yakuman > 6) fail("役満の個数が不正です(0〜6)");
  if (!isInt(honba) || honba < 0 || honba > 99) fail("本場数が不正です");
  if (yakuman === 0 && (!isInt(han) || han < 1 || han > 100)) fail("翻数が不正です(1〜100)");
  if (fu !== null && fu !== undefined) {
    if (!VALID_FU.includes(fu)) fail("符が不正です(20, 25, 30〜110の10符刻み)");
    if (win === "ron" && fu === 20) fail("ロンは20符になりません(最低30符)");
    if (fu === 25 && yakuman === 0 && han === 1) fail("25符は七対子(2翻以上)だけです。1翻25符は成立しません");
  }
  let base, level;
  if (yakuman) { base = 8000 * yakuman; level = "yakuman"; }
  else if (han >= 13) { base = 8000; level = "kazoe_yakuman"; }
  else if (han >= 11) { base = 6000; level = "sanbaiman"; }
  else if (han >= 8) { base = 4000; level = "baiman"; }
  else if (han >= 6) { base = 3000; level = "haneman"; }
  else if (han === 5) { base = 2000; level = "mangan"; }
  else {
    if (fu === null || fu === undefined) fail(`${han}翻は符が必要です(満貫未満は符で点数が変わります)`);
    base = fu * Math.pow(2, han + 2); level = "normal";
    if (base >= 2000) { base = 2000; level = "mangan"; }       // 切り上げ満貫は採用しない(1,920のまま)
  }
  let pay;
  if (win === "ron") pay = {ron: ceil100(base * (dealer ? 6 : 4)) + 300 * honba};
  else if (dealer) pay = {each: ceil100(base * 2) + 100 * honba};
  else pay = {dealer: ceil100(base * 2) + 100 * honba, child: ceil100(base) + 100 * honba};
  return {base_points: base, level, level_label: LEVEL_LABELS[level], payments: pay};
}

// ---------------------------------------------------------------- 符計算(fu_calc.calc_fu)
const WAIT_LABELS = {ryanmen: "両面", kanchan: "嵌張", penchan: "辺張", tanki: "単騎", shanpon: "シャンポン"};
const PAIR_LABELS = {none: "役なし(客風・数牌)", dragon: "三元牌", round_wind: "場風", seat_wind: "自風", double_wind: "連風牌(4符)"};

function calcFu({win, closed, wait, pair, melds, chiitoi}) {
  if (win !== "ron" && win !== "tsumo") fail("和了方法が不正です");
  const ceil10 = (x) => Math.ceil(x / 10) * 10;
  if (chiitoi) {
    if (!closed) fail("七対子は門前のみです");
    return {fu: 25, raw: 25, items: [["七対子", 25]]};
  }
  if (!WAIT_LABELS[wait]) fail("待ちが不正です");
  pair = pair || "none";
  if (!PAIR_LABELS[pair]) fail("雀頭が不正です");
  melds = melds || [];
  if (melds.length !== 4) fail("面子は4つ指定してください");
  for (const m of melds) {
    if (!["seq", "trip", "kan"].includes(m.kind)) fail("面子の種類が不正です");
    if (m.kind === "seq" && m.yao) fail("順子に么九の指定はできません");
    if (closed && m.open && m.kind !== "kan") fail("門前の和了に副露した面子があります");
  }
  if (wait === "shanpon") {
    const trips = melds.filter((m) => m.kind === "trip");
    if (!trips.length) fail("シャンポン待ちには刻子が必要です");
    if (win === "ron" && trips.filter((m) => m.completed).length !== 1) fail("ロンのシャンポン待ちは、ロンで完成した刻子を1つ指定してください");
  } else if (melds.some((m) => m.completed)) fail("完成した刻子の指定はシャンポン待ちのロンだけです");
  const items = [["副底", 20]];
  if (closed && win === "ron") items.push(["門前ロン", 10]);
  for (const m of melds) {
    if (m.kind === "seq") continue;
    let open = !!m.open;
    if (m.kind === "trip" && win === "ron" && wait === "shanpon" && m.completed) open = true;
    const f = (m.kind === "trip" ? 2 : 8) * (m.yao ? 2 : 1) * (open ? 1 : 2);
    items.push([(open ? "明" : "暗") + (m.kind === "trip" ? "刻" : "槓") + (m.yao ? "(么九)" : "(中張)"), f]);
  }
  if (pair === "dragon") items.push(["三元牌の雀頭", 2]);
  else if (pair === "round_wind") items.push(["場風の雀頭", 2]);
  else if (pair === "seat_wind") items.push(["自風の雀頭", 2]);
  else if (pair === "double_wind") items.push(["連風牌の雀頭", DOUBLE_WIND_PAIR_FU]);
  if (["kanchan", "penchan", "tanki"].includes(wait)) items.push([WAIT_LABELS[wait] + "待ち", 2]);
  const pinfu = melds.every((m) => m.kind === "seq") && pair === "none" && wait === "ryanmen";
  if (win === "tsumo" && !(closed && pinfu)) items.push(["ツモ", 2]);
  const raw = items.reduce((a, i) => a + i[1], 0);
  let fu = ceil10(raw);
  if (win === "ron" && fu < 30) fu = 30;
  return {fu, raw, items};
}

// ---------------------------------------------------------------- 参加者・状態
function validatePlayers(players) {
  if (!Array.isArray(players) || players.length !== 4) fail("参加者は4人を席順(1人目=起家)で指定してください");
  if (players.some((p) => typeof p !== "string" || !p || p !== p.trim())) fail("参加者名が不正です");
  if (new Set(players).size !== 4) fail("参加者が重複しています");
  return players.slice();
}

function startEvent(leagueType, format, players, meta) {
  if (!LEAGUES[leagueType]) fail("通常戦/交流戦を選んでください");
  if (!FORMATS[format]) fail("東風戦/半荘戦を選んでください");
  meta = meta || {};
  const section = meta.section;
  if (section !== null && section !== undefined && (!isInt(section) || section < 1 || section > 999)) fail("節番号は1以上の整数で入力してください");
  const date = meta.date;
  if (date !== null && date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail("日付が不正です");
  const ps = validatePlayers(players);
  const ev = {type: "start", league_type: leagueType, format, players: ps, date: date || null, section: section ?? null};
  // 開始時点の「通常戦の4人」(端末の設定の写し)。あとで設定を変えても、この対局のメモ判定は変わらない
  if (meta.regulars !== null && meta.regulars !== undefined) {
    const rg = validatePlayers(meta.regulars);
    if (leagueType === "regular" && !ps.every((p) => rg.includes(p))) fail("通常戦の参加者は、設定した4人にしてください");
    ev.regulars = rg;
  }
  return ev;
}

function newState(ev) {
  const players = ev.players, pts = {};
  players.forEach((p) => { pts[p] = START_POINTS; });
  return {league_type: ev.league_type, format: ev.format, date: ev.date, section: ev.section, players: players.slice(), first_dealer: players[0],
    points: pts, round_wind: "E", hand_no: 1, honba: 0, dealer: players[0], kyotaku: 0, riichi: [], hands: [], checks: [],
    format_changes: [], amendments: [], finished: false, finish: null, advice: [], regulars: Array.isArray(ev.regulars) ? ev.regulars.slice() : null};
}
const seatWind = (s, p) => WINDS[(s.players.indexOf(p) - s.players.indexOf(s.dealer) + 4) % 4];
const handLabel = (s) => `${WIND_KANJI[s.round_wind]}${s.hand_no}局` + (s.honba ? `${s.honba}本場` : "");
const requireOpen = (s) => { if (s.finished) fail("この対局は終了しています(取り消すと再開できます)"); };

function advance(s, renchan) {
  if (renchan) return;
  s.dealer = s.players[(s.players.indexOf(s.dealer) + 1) % 4];
  let no = s.hand_no + 1;
  if (no > 4) {
    if (s.round_wind === "N") fail("北場を超える進行は扱えません(対局終了を押してください)");
    s.round_wind = WINDS[WINDS.indexOf(s.round_wind) + 1]; no = 1;
  }
  s.hand_no = no;
}

function suggestHan(yaku, form, dora) {
  let total = 0;
  for (const n of yaku) {
    const i = YAKU[n];
    if (!i || i.yakuman || i.wind) return null;
    const h = form === "open" ? i.open : i.closed;
    if (h === null) return null;
    total += h;
  }
  return total + dora.omote + dora.ura + dora.aka;
}

// ---- 入力補助(画面用。状態を変えず、麻雀ルールも足さない。点数は calcScore/calcFu に任せる)
const WIND_TILE = {"東": "E", "南": "S", "西": "W", "北": "N"};
// 風牌の役が、和了者にとって 場風 / 自風 / 連風牌(両方) / どちらでもない のどれか
function windKind(s, winner, name) {
  const t = WIND_TILE[name]; if (!t) return null;
  const r = t === s.round_wind, m = !!winner && t === seatWind(s, winner);
  return r && m ? "double" : r ? "round" : m ? "seat" : "none";
}
// 役とドラから翻数を自動計算する。決められないとき(連風牌・役満の複合・成立しない役)は status を ok/yakuman 以外にして手動に任せる。
//   w: {winner, win_form, yaku, dora}。門前/副露は win_form(open=副露、それ以外=門前)。裏ドラは立直和了のときだけ数える。
function autoHan(s, w) {
  const out = (status, x) => Object.assign({status, han: null, yakuman: 0, yaku_han: 0, dora_han: 0, note: ""}, x);
  const form = w.win_form;
  if (!w.winner || !form) return out("none", {note: "和了者と和了形態を選ぶと翻数を自動計算します"});
  const names = (w.yaku || []).slice();
  if (form === "riichi" && !names.some((n) => RIICHI_YAKU.includes(n))) names.unshift("立直");
  const ym = names.filter((n) => YAKU[n] && YAKU[n].yakuman);
  if (ym.length === 1) return out("yakuman", {yakuman: 1, note: `${ym[0]}(役満)`});
  if (ym.length > 1) return out("manual", {note: "役満が複数選ばれています。複合・ダブル役満の扱いは未決のため、翻数を手動で選んでください"});
  if (!names.length) return out("none", {note: "役を選ぶと翻数を自動計算します(ドラだけでは和了できません)"});
  let sum = 0;
  for (const n of names) {
    const i = YAKU[n];
    if (!i) return out("manual", {note: `未知の役です: ${n}`});
    if (i.wind) {
      const k = windKind(s, w.winner, n);
      if (k === "double") return out("manual", {note: `${n}は連風牌です。連風牌の翻数は未決のため、翻数を手動で選んでください`});
      if (k === "none") return out("manual", {note: `${n}は場風でも自風でもないため役になりません`});
      sum += 1; continue;
    }
    const h = form === "open" ? i.open : i.closed;
    if (h === null) return out("manual", {note: `${n}は副露では成立しません`});
    sum += h;
  }
  const d = w.dora || {}, dora = (d.omote || 0) + (form === "riichi" ? (d.ura || 0) : 0) + (d.aka || 0);
  return out("ok", {han: sum + dora, yaku_han: sum, dora_han: dora});
}
// 符を決められる役(平和・七対子)だけ符を自動で返す。それ以外は null(利用者が30符・40符などを選ぶ)。
//   平和は門前・両面・雀頭が役牌でない順子4つとして calcFu に計算させる(ロン30符・ツモ20符)。
function autoFu(w) {
  const names = w.yaku || [];
  if (!w.win_type || !w.win_form || w.win_form === "open") return null;
  const pinfu = names.includes("平和"), chiitoi = names.includes("七対子");
  if (pinfu && chiitoi) return null;
  if (chiitoi) { const r = calcFu({win: w.win_type, closed: true, chiitoi: true}); return {fu: r.fu, raw: r.raw, items: r.items, auto: "七対子", label: `七対子 ${r.fu}符`}; }
  if (pinfu) {
    const seq = () => ({kind: "seq", open: false, yao: false, completed: false});
    const r = calcFu({win: w.win_type, closed: true, wait: "ryanmen", pair: "none", melds: [seq(), seq(), seq(), seq()]});
    return {fu: r.fu, raw: r.raw, items: r.items, auto: "平和", label: `平和${w.win_type === "ron" ? "ロン" : "ツモ"} ${r.fu}符`};
  }
  return null;
}

function checkDora(d) {
  if (d === undefined || d === null) d = {};
  if (typeof d !== "object") fail("ドラの指定が不正です");
  const out = {};
  for (const k of ["omote", "ura", "aka"]) {
    const v = d[k] === undefined ? 0 : d[k];
    if (!isInt(v) || v < 0 || v > MAX_DORA) fail("ドラの枚数が不正です");
    out[k] = v;
  }
  if (out.aka > AKA_LIMIT) fail(`赤ドラは最大${AKA_LIMIT}枚です`);
  return out;
}

function normalizeWin(s, ev) {
  const players = s.players, wt = ev.win_type, winner = ev.winner;
  const dealIn = ev.deal_in === undefined ? null : ev.deal_in;
  if (wt !== "ron" && wt !== "tsumo") fail("ロン/ツモを選んでください");
  if (!players.includes(winner)) fail("和了者を選んでください");
  if (wt === "ron") {
    if (!players.includes(dealIn)) fail("放銃者を選んでください");
    if (dealIn === winner) fail("和了者と放銃者が同じです");
  } else if (dealIn !== null) fail("ツモに放銃者は指定できません");
  const riichi = s.riichi.includes(winner), form = ev.win_form;
  if (!WIN_FORMS[form]) fail("和了形態(立直・門前ダマ・副露)を選んでください");
  if (riichi && form !== "riichi") fail("立直している和了者の和了形態は「立直」です");
  if (!riichi && form === "riichi") fail("立直していない和了者を立直和了にはできません");
  let yaku = ev.yaku || [];
  if (!Array.isArray(yaku) || new Set(yaku).size !== yaku.length) fail("役の指定が不正です");
  for (const n of yaku) {
    const i = YAKU[n];
    if (!i) fail(`未知の役です: ${n}`);
    if (i.winType && i.winType !== wt) fail(`${n}は${i.winType === "tsumo" ? "ツモ" : "ロン"}限定の役です`);
    if (form === "open" && i.open === null) fail(`${n}は副露では成立しません`);
    if ((RIICHI_YAKU.includes(n) || i.needsRiichi) && form !== "riichi") fail(`${n}は立直和了のときだけです`);
  }
  if (form === "riichi" && !yaku.some((n) => RIICHI_YAKU.includes(n))) yaku = ["立直"].concat(yaku);
  const dora = checkDora(ev.dora);
  if (dora.ura && form !== "riichi") fail("裏ドラは立直和了のときだけです");
  const yakuman = ev.yakuman === undefined ? 0 : ev.yakuman;
  let han = ev.han === undefined ? null : ev.han, fu = ev.fu === undefined ? null : ev.fu;
  if (!isInt(yakuman) || yakuman < 0 || yakuman > 6) fail("役満の個数が不正です");
  const warnings = [];
  if (yakuman === 0) {
    if (!isInt(han) || han < 1 || han > 100) fail("翻数を選んでください");
    const sug = suggestHan(yaku, form, dora);
    if (sug !== null && sug !== han) warnings.push(`翻数${han}が役とドラの合計${sug}と一致しません(役の入力漏れ・符計算の確認をしてください)`);
    if (sug === null) warnings.push("役に風牌・役満が含まれるため、翻数は自動照合していません");
  } else han = null;
  if (yakuman || (han !== null && han >= 5)) fu = null;
  else if (fu === null) fail("符を選んでください(満貫未満は符で点数が変わります)");
  const fd = ev.fu_detail === undefined ? null : ev.fu_detail;
  if (fd !== null && typeof fd !== "object") fail("符計算の内訳が不正です");
  return {win: {win_type: wt, winner, deal_in: dealIn, win_form: form, yaku, han, fu, yakuman, dora, fu_detail: fd}, warnings};
}

function winMoves(s, w) {
  const dealer = s.dealer, r = calcScore({dealer: w.winner === dealer, win: w.win_type, han: w.han, fu: w.fu, honba: s.honba, yakuman: w.yakuman});
  const mv = {}; s.players.forEach((p) => { mv[p] = 0; });
  if (w.win_type === "ron") { mv[w.winner] += r.payments.ron; mv[w.deal_in] -= r.payments.ron; }
  else for (const p of s.players) {
    if (p === w.winner) continue;
    const amt = w.winner === dealer ? r.payments.each : (p === dealer ? r.payments.dealer : r.payments.child);
    mv[p] -= amt; mv[w.winner] += amt;
  }
  return {mv, r};
}

// ---- ダブロン(同じ放銃者への2人和了。C01の確定仕様): 操作 win に任意の extra_wins(2人目の和了1件)を持たせる。
//   extra_wins が無い操作(v6までの保存データ)は従来どおり1人和了。放銃者・ロンは2人共通。三家和(3人)は未対応。
//   点数: 放銃者が両和了者へそれぞれ支払う(本場は各和了者に300点×本場)。立直棒・供託は和了者2人で折半(ダブロン後の供託は0)。
//   親が和了者に含まれれば連荘(本場+1)、含まれなければ親流れ(本場0)。
const extraWinsOf = (ev) => {
  const x = ev.extra_wins;
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x)) fail("ダブロンの指定が不正です");
  if (x.length > 1) fail("三家和(3人和了)は未対応です。ダブロンは2人までです");
  return x;
};
// 1件または2件の和了を検証して返す。{wins: [正規化した和了...], warnings: [...]}(2件のときの警告は和了者名つき)
function normalizeWins(s, ev) {
  const extra = extraWinsOf(ev), first = normalizeWin(s, ev);
  if (!extra.length) return {wins: [first.win], warnings: first.warnings};
  if (ev.win_type !== "ron") fail("ダブロンはロンのときだけです");
  const x = extra[0];
  if (!x || typeof x !== "object" || Array.isArray(x)) fail("2人目の和了内容が不正です");
  if (x.winner === first.win.winner) fail("2人の和了者が同じです");
  const second = normalizeWin(s, Object.assign({}, x, {type: "win", win_type: "ron", deal_in: first.win.deal_in}));
  return {wins: [first.win, second.win],
    warnings: first.warnings.map((m) => `${first.win.winner}: ${m}`).concat(second.warnings.map((m) => `${second.win.winner}: ${m}`))};
}
// 和了ごとの点数(本場込み・供託を含まない)と、局全体の点棒の移動(供託の配分を含まない)
function winsMoves(s, wins) {
  const parts = wins.map((w) => Object.assign({win: w}, winMoves(s, w))), mv = {};
  s.players.forEach((p) => { mv[p] = parts.reduce((a, x) => a + x.mv[p], 0); });
  return {parts, mv};
}
// 立直棒・供託 pot を和了者で分ける(1人なら全額、2人なら折半)。100点単位で割り切れないときは推測で配らず拒否する
function potShares(pot, n) {
  if (n === 1) return [pot];
  if (pot % (n * 100) !== 0) fail(`供託${pot}点を${n}人で均等に分けられません`);
  return Array.from({length: n}, () => pot / n);
}

function previewWin(s, ev) {
  requireOpen(s);
  const {wins, warnings} = normalizeWins(s, ev), {parts, mv} = winsMoves(s, wins);
  const pot = s.kyotaku + RIICHI_STICK * s.riichi.length, shares = potShares(pot, wins.length), share = {};
  wins.forEach((w, i) => { share[w.winner] = shares[i]; });
  const out = parts.map((x, i) => ({win: x.win, payments: x.r.payments, base_points: x.r.base_points, level: x.r.level_label, kyotaku_share: shares[i],
    han_suggest: suggestHan(x.win.yaku, x.win.win_form, x.win.dora)}));
  const f = out[0];
  return {win: f.win, wins: out, moves: mv, share, kyotaku_won: pot, payments: f.payments, base_points: f.base_points, level: f.level, warnings, han_suggest: f.han_suggest};
}

function drawMoves(s, ev) {
  const kind = ev.kind;
  if (kind !== "exhaustive" && kind !== "nine_terminals") fail("流局の種類を選んでください");
  const players = s.players, mv = {}; players.forEach((p) => { mv[p] = 0; });
  if (kind === "nine_terminals") return {kind, mv, tenpai: null};
  const t = ev.tenpai;
  if (!t || typeof t !== "object" || players.some((p) => typeof t[p] !== "boolean") || Object.keys(t).length !== 4) fail("4人のテンパイ/ノーテンを選んでください");
  const n = players.filter((p) => t[p]).length;
  if (n >= 1 && n <= 3) players.forEach((p) => { mv[p] = t[p] ? NOTEN_TOTAL / n : -NOTEN_TOTAL / (4 - n); });   // 人数割り(equal_split)
  return {kind, mv, tenpai: Object.assign({}, t)};
}

function afterHand(s, rec) {
  const adv = [], last = LAST_WIND[s.format];
  if (rec.round_wind === last && rec.hand_no === 4 && !rec.renchan)
    adv.push({code: "end_candidate", message: `${FORMATS[s.format]}の規定の最終局が終わりました。終了するか延長するかを選んでください`});
  if (Object.values(s.points).some((v) => v < 0)) adv.push({code: "bust", message: "持ち点がマイナスの人がいます(トビ終了の扱いを確認してください)"});
  if (s.format === "hanchan" && rec.round_wind === "E" && rec.hand_no === 4 && !rec.renchan && !s.checks.some((c) => c.after_seq === rec.seq))
    adv.push({code: "east_check", message: "東場が終わりました。点数確認をおすすめします"});
  s.advice = adv;
}

function endHand(s, rec, delta, renchan, kyotakuAfter) {
  const start = Object.assign({}, s.points);
  s.players.forEach((p) => { s.points[p] += delta[p]; });
  Object.assign(rec, {seq: s.hands.length + 1, round_wind: s.round_wind, hand_no: s.hand_no, honba: s.honba, dealer: s.dealer,
    kyotaku_before: s.kyotaku, riichi: s.riichi.slice(), start_points: start, delta: Object.assign({}, delta),
    end_points: Object.assign({}, s.points), kyotaku_after: kyotakuAfter, renchan});
  s.hands.push(rec);
  s.kyotaku = kyotakuAfter; s.riichi = [];
  s.honba = (renchan || rec.outcome === "draw") ? s.honba + 1 : 0;
  advance(s, renchan);
  afterHand(s, rec);
}

function verification(s) {
  const problems = [];
  const total = Object.values(s.points).reduce((a, b) => a + b, 0) + s.kyotaku + RIICHI_STICK * s.riichi.length;
  if (total !== START_POINTS * 4) problems.push(`持ち点と供託の合計が${total.toLocaleString("ja-JP")}点です(100,000点でありません)`);
  let prev = {}; s.players.forEach((p) => { prev[p] = START_POINTS; });
  for (const h of s.hands) {
    if (s.players.some((p) => h.start_points[p] !== prev[p])) problems.push(`${h.seq}局目の開始時の持ち点が前局の終了時と一致しません`);
    const sum = Object.values(h.delta).reduce((a, b) => a + b, 0) + (h.kyotaku_after - h.kyotaku_before);
    if (sum !== 0) problems.push(`${h.seq}局目の点数移動(供託を含む)の合計が0になりません`);
    prev = h.end_points;
  }
  return {ok: problems.length === 0, problems, check_mismatches: s.checks.filter((c) => !c.ok).length, total};
}

function checkObserved(s, obs) {
  if (!obs || typeof obs !== "object" || Object.keys(obs).length !== 4 || s.players.some((p) => !isInt(obs[p]))) fail("実際の持ち点は4人分を整数で入力してください");
  const diff = {}; s.players.forEach((p) => { diff[p] = obs[p] - s.points[p]; });
  return diff;
}

function applyEvent(s, ev) {
  const t = ev.type;
  if (t === "riichi") {
    requireOpen(s);
    const p = ev.player;
    if (!s.players.includes(p)) fail("立直者が不正です");
    if (s.riichi.includes(p)) fail(`${p}はこの局で立直済みです(誤操作は「取り消し」)`);
    if (s.points[p] < RIICHI_STICK) fail(`${p}の持ち点が${RIICHI_STICK}点未満のため立直できません(扱いは未決)`);
    s.riichi.push(p); s.points[p] -= RIICHI_STICK;
  } else if (t === "riichi_cancel") {        // 立直の誤タップの取り消し(この局の立直だけ。棒を戻す)
    requireOpen(s);
    const p = ev.player;
    if (!s.players.includes(p)) fail("立直者が不正です");
    if (!s.riichi.includes(p)) fail(`${p}はこの局で立直していません`);
    s.riichi.splice(s.riichi.indexOf(p), 1); s.points[p] += RIICHI_STICK;
  } else if (t === "win") {
    requireOpen(s);
    const {wins, warnings} = normalizeWins(s, ev), {parts, mv} = winsMoves(s, wins);
    const pot = s.kyotaku + RIICHI_STICK * s.riichi.length, shares = potShares(pot, wins.length), delta = Object.assign({}, mv);
    wins.forEach((w, i) => { delta[w.winner] += shares[i]; });
    for (const p of s.riichi) { s.points[p] += RIICHI_STICK; delta[p] -= RIICHI_STICK; }
    // win/payments/level は先頭の和了(従来の形のまま)。2人目は extra に持つ。親が和了者に含まれれば連荘
    const r = parts[0].r, extra = parts.slice(1).map((x) => ({win: x.win, base_points: x.r.base_points, payments: x.r.payments, level: x.r.level}));
    endHand(s, {outcome: wins[0].win_type, win: wins[0], extra, base_points: r.base_points, payments: r.payments, level: r.level, kyotaku_won: pot, kyotaku_shares: shares, warnings},
      delta, wins.some((w) => w.winner === s.dealer), 0);
  } else if (t === "draw") {
    requireOpen(s);
    const {kind, mv, tenpai} = drawMoves(s, ev), pot = s.kyotaku + RIICHI_STICK * s.riichi.length, delta = Object.assign({}, mv);
    for (const p of s.riichi) { s.points[p] += RIICHI_STICK; delta[p] -= RIICHI_STICK; }
    const rec = {outcome: "draw", draw_kind: kind, tenpai, warnings: []};
    if (kind === "nine_terminals") rec.warnings.push("九種九牌: 罰符なし・親連荘・供託は持ち越し(既存C01の扱いに合わせています)");
    endHand(s, rec, delta, kind === "nine_terminals" ? true : tenpai[s.dealer], pot);
  } else if (t === "format") {
    requireOpen(s);
    const f = ev.format;
    if (!FORMATS[f]) fail("形式が不正です");
    if (f === s.format) fail(`すでに${FORMATS[f]}です`);
    if (s.round_wind !== "E") fail("南場以降は形式を変更できません");        // 半荘戦⇄東風戦。東場のうちだけ
    s.format_changes.push({from: s.format, to: f, at_seq: s.hands.length + 1, label: handLabel(s)});
    s.format = f;
  } else if (t === "check") {
    const obs = ev.observed === undefined ? null : ev.observed;
    const diff = obs === null ? null : checkObserved(s, obs);
    s.checks.push({after_seq: s.hands.length, label: handLabel(s), computed: Object.assign({}, s.points), observed: obs, diff,
      ok: diff === null || !Object.values(diff).some((v) => v)});
    s.advice = s.advice.filter((a) => a.code !== "east_check");
  } else if (t === "finish") {
    requireOpen(s);
    const diff = checkObserved(s, ev.observed);       // 終了時は実際の持ち点4人分が必須(計算値と照合する)
    s.finished = true;
    s.finish = {label: handLabel(s), computed: Object.assign({}, s.points), observed: Object.assign({}, ev.observed), diff,
      match: !Object.values(diff).some((v) => v), kyotaku: s.kyotaku, riichi_pending: s.riichi.slice(), verification: verification(s)};
  } else fail(`未知の操作です: ${t}`);
}

// ---- 過去局の修正(amend)。操作列は書き換えず、末尾に修正を追記する。
//   riichi_add / riichi_remove: 第seq局の(和了者以外の)立直を追加/解除
//   win_edit: 第seq局の和了内容(EDIT_KEYS だけ)を差し替える。和了者本人の立直は win_form(立直かどうか)に合わせて同時に付け外しする
//             ダブロンの局は extra(2人目の和了内容1件)も指定する(和了者・放銃者・ダブロンかどうかは変えられない)
// replay() が、対象局の和了/流局の直前にその修正を差し込んでから通常どおり再生する(以降の持ち点・供託は自動で再計算される)。
const AMEND_OPS = ["riichi_add", "riichi_remove", "win_edit"];
const EDIT_KEYS = ["win_form", "yaku", "han", "fu", "yakuman", "dora", "fu_detail"];     // 和了者・放銃者・ロン/ツモは含めない
function checkEditShape(w) {
  if (!w || typeof w !== "object" || Array.isArray(w)) fail("和了内容の指定が不正です");
  if (Object.keys(w).some((k) => !EDIT_KEYS.includes(k))) fail("和了者・放銃者・ロン/ツモなど、修正できない項目が含まれています");
  if (EDIT_KEYS.some((k) => k !== "fu_detail" && !Object.prototype.hasOwnProperty.call(w, k))) fail("和了内容の指定が不足しています");
}
function collectAmends(events) {                  // 修正の形・対象局・終了前かを、再生の前に検査する。{局番号: [修正...]}
  const by = {};
  let ended = 0, fin = false;
  for (let i = 1; i < events.length; i++) {
    const e = events[i];
    if (e.type === "win" || e.type === "draw") ended++;
    else if (e.type === "finish") fin = true;
    else if (e.type === "amend") {
      if (fin) fail("終了済みの対局は修正できません(取り消して再開してから修正してください)");
      if (!AMEND_OPS.includes(e.op)) fail(`未知の修正です: ${e.op}`);
      if (!isInt(e.seq) || e.seq < 1 || e.seq > ended) fail("存在しない局は修正できません");
      if (e.op === "win_edit") {
        checkEditShape(e.win);
        if (e.extra !== undefined) {                       // ダブロンの局: 2人目の和了内容(和了者は含めない)
          if (!Array.isArray(e.extra) || e.extra.length > 1) fail("和了内容の指定が不正です");
          e.extra.forEach(checkEditShape);
        }
      }
      (by[e.seq] = by[e.seq] || []).push(e);
    }
  }
  return by;
}
function amendRiichi(s, p, add) {
  const no = s.hands.length + 1;
  if (add) {
    if (s.riichi.includes(p)) fail(`${p}は${no}局目で立直済みです`);
    if (s.points[p] < RIICHI_STICK) fail(`${p}の持ち点が${RIICHI_STICK}点未満になるため、${no}局目の立直を追加できません`);
    s.riichi.push(p); s.points[p] -= RIICHI_STICK;
  } else {
    if (!s.riichi.includes(p)) fail(`${p}は${no}局目で立直していません`);
    s.riichi.splice(s.riichi.indexOf(p), 1); s.points[p] += RIICHI_STICK;
  }
}
// 対象局の和了/流局の直前(その局の立直が出そろった状態)で適用する。戻り値は、実際に再生する和了/流局の操作
function applyAmends(s, list, endEv) {
  let end = endEv;
  for (const a of list || []) {
    const seq = s.hands.length + 1;
    if (a.op === "win_edit") {
      if (end.type !== "win") fail("流局の局は和了内容を修正できません");
      const xs = extraWinsOf(end), ex = a.extra === undefined ? [] : a.extra;
      if (ex.length !== xs.length) fail(xs.length ? "ダブロンの局は、2人分の和了内容を指定してください" : "この局はダブロンではありません(2人目の和了内容は指定できません)");
      const ps = [end.winner].concat(xs.map((x) => x.winner)), edits = [a.win].concat(ex);
      if (!ps.every((p) => s.players.includes(p))) fail("和了者を選んでください");
      const flips = ps.map((p, i) => {                          // 和了者それぞれの立直を、和了形態(立直かどうか)に合わせて付け外しする
        const on = s.riichi.includes(p), want = edits[i].win_form === "riichi";
        if (on !== want) amendRiichi(s, p, want);
        return on === want ? null : want ? "add" : "remove";
      });
      end = Object.assign({type: "win", win_type: end.win_type, winner: ps[0], deal_in: end.deal_in === undefined ? null : end.deal_in}, a.win);
      if (xs.length) end.extra_wins = xs.map((x, i) => Object.assign({winner: x.winner}, ex[i]));
      winsMoves(s, normalizeWins(s, end).wins);                 // 途中の修正も、それぞれ既存の入力規則・点数計算を満たすこと
      const rec = {seq, op: a.op, player: ps[0], riichi: flips[0]};
      if (xs.length) rec.extra = [{player: ps[1], riichi: flips[1]}];
      s.amendments.push(rec);
    } else {
      const p = a.player;
      if (!s.players.includes(p)) fail("立直者が不正です");
      if (end.type === "win" && [end.winner].concat(extraWinsOf(end).map((x) => x.winner)).includes(p)) fail("和了者本人の立直は、役・裏ドラ・翻数と連動するため「和了内容を修正」で変更してください");
      amendRiichi(s, p, a.op === "riichi_add");
      s.amendments.push({seq, op: a.op, player: p});
    }
  }
  return end;
}
// stopSeq を指定すると、第stopSeq局の和了/流局の直前(修正適用後)の状態を返す
function replay(events, stopSeq) {
  if (!events || !events.length || events[0].type !== "start") fail("対局が開始されていません");
  const s = newState(events[0]), by = collectAmends(events);
  for (let i = 1; i < events.length; i++) {
    let e = events[i];
    if (e.type === "amend") continue;                 // 対象局の終わりで適用済み
    const seq = s.hands.length + 1, ends = e.type === "win" || e.type === "draw";
    if (ends) {
      requireOpen(s); e = applyAmends(s, by[seq], e);
      if (stopSeq === seq) return s;
    }
    applyEvent(s, e);
    if (ends && by[seq]) s.hands[seq - 1].amended = s.amendments.filter((a) => a.seq === seq).map((a) => {
      const o = Object.assign({}, a); delete o.seq; return o; });
  }
  if (stopSeq !== undefined) fail("存在しない局は修正できません");
  return s;
}
// 和了内容の修正画面用: 対象局の和了直前の状態(親・場風・本場・供託・立直者)と、現在の和了内容。保存データは変えない
function winEditContext(events, seq) {
  const full = replay(events);
  if (full.finished) fail("終了済みの対局は修正できません(取り消して再開してから修正してください)");
  const h = full.hands[seq - 1];
  if (!h) fail("存在しない局は修正できません");
  if (!h.win) fail("流局の局は和了内容を修正できません");
  return {state: replay(events, seq), win: h.win, extra: (h.extra || []).map((x) => x.win)};
}
// 和了内容の同一性(役の並び順は区別しない)
const oneWinKey = (w, riichi) => JSON.stringify([w.win_form, w.yaku.slice().sort(), w.han, w.fu, w.yakuman, w.dora, w.fu_detail, riichi]);
const winKey = (h) => h.win ? [h.win].concat((h.extra || []).map((x) => x.win)).map((w) => oneWinKey(w, h.riichi.includes(w.winner))).join("|") : "";

// 局進行の指紋: 後続局の同一性(局順序・親・本場・和了/流局・連荘・和了者・放銃者)。点数や供託は含めない
function flowFingerprint(s) {
  return JSON.stringify({
    hands: s.hands.map((h) => [h.seq, h.round_wind, h.hand_no, h.honba, h.dealer, h.outcome, h.renchan,
      h.outcome === "draw" ? [h.draw_kind, h.tenpai] : [h.win.winner, h.win.win_type, h.win.deal_in].concat(h.extra && h.extra.length ? [h.extra.map((x) => x.win.winner)] : [])]),     // ダブロンの2人目は、ある局だけ末尾に加える(単独和了は従来の形)
    now: [s.round_wind, s.hand_no, s.honba, s.dealer, s.format, s.finished]});
}
const handName = (h) => `${WIND_KANJI[h.round_wind]}${h.hand_no}局${h.honba ? h.honba + "本場" : ""}`;
// 修正の確認(保存しない)。修正後の操作列を全件再生して検証し、修正前後の差分を返す。問題があれば GameError。
function amendPreview(events, ev) {
  if (!ev || ev.type !== "amend") fail("修正の指定が不正です");
  const before = replay(events);
  if (before.finished) fail("終了済みの対局は修正できません(取り消して再開してから修正してください)");
  const after = replay(events.concat([ev]));                        // 後続の操作の再生・持ち点不足などはここで例外になる
  if (flowFingerprint(before) !== flowFingerprint(after)) fail("局進行が変わるため修正できません");
  const v = verification(after);
  if (!v.ok) fail("修正後の点数検証に失敗しました: " + v.problems.join(" / "));
  const h0 = before.hands[ev.seq - 1], h1 = after.hands[ev.seq - 1], hands = [];
  if (ev.op === "win_edit") {
    const same = (k) => h0.win[k] === h1.win[k];
    const e0 = h0.extra || [], e1 = h1.extra || [];
    if (!["winner", "win_type", "deal_in"].every(same) || e0.length !== e1.length || e0.some((x, i) => x.win.winner !== e1[i].win.winner)) fail("和了者・放銃者・ロン/ツモは変更できません");
    if (winKey(h0) === winKey(h1)) fail("変更がありません");
  }
  const detail = (h) => h.win ? {win: h.win, payments: h.payments, level: h.level, kyotaku_won: h.kyotaku_won, warnings: h.warnings,
    extra: (h.extra || []).map((x) => ({win: x.win, payments: x.payments, level: x.level})), kyotaku_shares: h.kyotaku_shares || [h.kyotaku_won]} : null;
  for (let i = ev.seq - 1; i < after.hands.length; i++) {
    const a = before.hands[i], b = after.hands[i];
    if (JSON.stringify([a.end_points, a.delta, a.kyotaku_after, a.riichi]) !== JSON.stringify([b.end_points, b.delta, b.kyotaku_after, b.riichi]))
      hands.push({seq: b.seq, label: handName(b), before: {delta: a.delta, end_points: a.end_points, kyotaku_after: a.kyotaku_after, riichi: a.riichi},
        after: {delta: b.delta, end_points: b.end_points, kyotaku_after: b.kyotaku_after, riichi: b.riichi}});
  }
  const potOf = (s) => s.kyotaku + RIICHI_STICK * s.riichi.length;
  const points = {}; after.players.forEach((p) => { points[p] = {before: before.points[p], after: after.points[p]}; });
  const bad = (s) => s.checks.filter((c) => !c.ok).length;
  const checks = after.checks.map((c, i) => ({label: c.label, before_ok: before.checks[i].ok, after_ok: c.ok})).filter((c) => c.before_ok !== c.after_ok);
  const warnings = [];
  if (bad(after) > bad(before)) warnings.push(`点数確認との不一致が${bad(before)}件から${bad(after)}件に増えます(実際の持ち点と合わなくなる点数確認があります)`);
  else if (bad(after) < bad(before)) warnings.push(`点数確認との不一致が${bad(before)}件から${bad(after)}件に減ります`);
  return {state: after, target: {seq: ev.seq, label: handName(h0), op: ev.op, player: ev.op === "win_edit" ? h0.win.winner : ev.player,
      riichi_before: h0.riichi, riichi_after: h1.riichi, kyotaku_after_before: h0.kyotaku_after, kyotaku_after_after: h1.kyotaku_after,
      win_before: detail(h0), win_after: detail(h1)},
    flow_same: true, hands, points, pot: {before: potOf(before), after: potOf(after)}, kyotaku: {before: before.kyotaku, after: after.kyotaku},
    checks, checks_bad: {before: bad(before), after: bad(after)}, warnings};
}

// 画面用(replay の結果に表示用の項目を足す)
function publicState(s) {
  const out = Object.assign({}, s);
  out.label = handLabel(s); out.format_label = FORMATS[s.format]; out.league_label = LEAGUES[s.league_type];
  out.seat_winds = {}; s.players.forEach((p) => { out.seat_winds[p] = seatWind(s, p); });
  out.pot = s.kyotaku + RIICHI_STICK * s.riichi.length;
  out.verification = verification(s);
  return out;
}

// ---------------------------------------------------------------- 既存C01互換メモの生成
// 形式は tests/helpers_memo.SYNTH_MEMO と同じ(memo_parser が警告なく読める表記だけを使う):
//   {YYYYMMDD} 第N節 {通常戦|交流戦} {半荘戦|東風戦} / 起家 名前 / 各局(局見出し・立直・和了・役ドラ・飜符・点数)/ 最終点
//   「飜符：」行は既存のメモ解析が無視する欄(飜・符の記録欄はないため原文に残す)。
//   和了形態・符の内訳など既存形式で表せない情報はメモに入れず、extData() で別に保持する。
const SP = "　";
const fmtYaku = (n) => n;                          // 正式名のまま(門前清自摸和も memo_parser が読む)
function pad2(n) { return String(n).padStart(2, "0"); }

function handBlock(h) {
  const L = [];
  L.push(`${WIND_KANJI[h.round_wind]}${h.hand_no}局${h.honba ? h.honba + "本場" : ""}${SP}親${SP}${h.dealer}`);
  L.push(h.riichi.length ? `立直${SP}${h.riichi.join(SP)}` : `立直${SP}なし`);
  if (h.outcome === "draw") {
    if (h.draw_kind === "nine_terminals") L.push(`和了${SP}九種九牌`);
    else {
      const tp = Object.keys(h.tenpai).filter((p) => h.tenpai[p]);
      if (tp.length === 0) L.push(`和了${SP}流局${SP}全員ノーテン`);
      else if (tp.length === 4) L.push(`和了${SP}流局${SP}全員テンパイ`);
      else {
        L.push(`和了${SP}流局`);
        const nT = tp.length, up = NOTEN_TOTAL / nT, down = NOTEN_TOTAL / (4 - nT);
        const order = Object.keys(h.tenpai);
        L.push(`流局精算${SP}` + order.map((p) => `${p} ${h.tenpai[p] ? "+" + up : "-" + down}`).join("、"));
      }
    }
    return L;
  }
  // 和了ごとに「和了」の見出しを付けて並べる(ダブロンは2件。点数は各和了者への支払額=本場込み・供託を含まない)
  const wins = [{w: h.win, pay: h.payments}].concat((h.extra || []).map((x) => ({w: x.win, pay: x.payments})));
  for (const {w, pay} of wins) {
    L.push(`和了${SP}${w.winner}${w.win_type === "ron" ? "ロン" + w.deal_in + "から" : "ツモ"}`);
    const toks = w.yaku.map(fmtYaku);
    if (w.dora.omote) toks.push(`表${w.dora.omote}`);
    if (w.dora.ura) toks.push(`裏${w.dora.ura}`);
    if (w.dora.aka) toks.push(`赤${w.dora.aka}`);
    if (toks.length) L.push(toks.join(" "));
    L.push(`飜符：` + (w.yakuman ? (w.yakuman > 1 ? `${w.yakuman}倍役満` : "役満") : `${w.han}翻` + (w.fu ? `${w.fu}符` : "")));
    if (w.win_type === "ron") L.push(String(pay.ron));
    else if (w.winner === h.dealer) L.push(`${pay.each}all`);
    else L.push(`${pay.dealer}/${pay.child}`);
  }
  return L;
}

// 生成できるメモに残る(既存解析で警告になる)可能性の事前確認。利用者に見せる。
// fallbackRegulars: 開始イベントに通常戦の4人が無い古い保存(設定機能より前)のときだけ、端末の現在の設定を使う
function memoWarnings(s, fallbackRegulars) {
  const w = [];
  if (s.section === null || s.section === undefined) w.push("節番号が未入力です(C01側で入力が必要になります)");
  if (!s.hands.length) w.push("終了した局がありません");
  const east = new Set(s.hands.filter((h) => h.round_wind === "E").map((h) => h.hand_no));
  if (![1, 2, 3, 4].every((n) => east.has(n))) w.push("東1〜東4局がそろっていないため、C01側で席順を導けません(警告が出ます)");
  if (!s.finished) w.push("対局が終了していないため、最終点は出力しません(C01側で『最終点なし』の警告が出ます)");
  else if (!s.finish.match) w.push("実際の最終点が計算値と一致していません(メモには実際の値を出力します。C01側で不一致の警告が出ます)");
  const reg = s.regulars || (Array.isArray(fallbackRegulars) && fallbackRegulars.length === 4 ? fallbackRegulars : null);
  const extra = reg ? s.players.filter((p) => !reg.includes(p)) : [];
  if (!reg) w.push("通常戦の4人の名前が未設定のため、参加者の判定を省略しました");
  if (s.league_type === "regular" && extra.length) w.push("通常戦に設定した4人以外の参加者がいます");
  if (extra.length) {
    const memo = generateMemo(s);
    for (const p of extra) {
      const c = memo.split("\n").filter((l) => l.includes(p)).length;
      if (c < 2) w.push(`${p}さんがメモ上で1か所しか現れないため、C01が参加者として認識できない可能性があります`);
    }
  }
  for (const p of s.players) if (!/^[^\s\d、,・]{1,6}$/.test(p)) w.push(`参加者名「${p}」はC01のメモ解析が読めない形式です(6文字以内・数字や区切り文字なし)`);
  if (s.riichi.length) w.push("進行中の局の立直はメモに出力しません(局が終わってから出力されます)");
  return w;
}

function generateMemo(s) {
  const L = [];
  if (s.date) L.push(`${s.date.replace(/-/g, "")}${s.section !== null && s.section !== undefined ? ` 第${s.section}節` : ""} ${LEAGUES[s.league_type]} ${FORMATS[s.format]}`);
  L.push(`起家${SP}${s.first_dealer}`);
  for (const h of s.hands) { L.push(""); L.push(...handBlock(h)); }
  if (s.finished) {
    L.push("");
    for (const p of s.players) L.push(`${p}${SP}${s.finish.observed[p]}`);
  }
  return L.join("\n") + "\n";
}

// 既存メモ形式で表せない情報(別途保持。メモには入れない)
function extData(s, meta) {
  return {format: "c01-mobile-ext", version: 1, game_id: meta && meta.id || null, start_op: meta && meta.start_op || null,
    league_type: s.league_type, game_format: s.format, format_changes: s.format_changes, amendments: s.amendments, date: s.date, section: s.section,
    players: s.players, finished: s.finished, checks: s.checks, finish: s.finish,
    hands: s.hands.map((h) => ({seq: h.seq, label: `${WIND_KANJI[h.round_wind]}${h.hand_no}局${h.honba ? h.honba + "本場" : ""}`, dealer: h.dealer,
      riichi_order: h.riichi, outcome: h.outcome,
      win: h.win ? {win_form: h.win.win_form, han: h.win.han, fu: h.win.fu, yakuman: h.win.yakuman, fu_detail: h.win.fu_detail, dora: h.win.dora} : null,
      ...(h.extra && h.extra.length ? {extra_wins: h.extra.map((x) => ({winner: x.win.winner, win_form: x.win.win_form, han: x.win.han, fu: x.win.fu, yakuman: x.win.yakuman, fu_detail: x.win.fu_detail, dora: x.win.dora}))} : {}),
      draw_kind: h.draw_kind || null, kyotaku_before: h.kyotaku_before, kyotaku_after: h.kyotaku_after, start_points: h.start_points, end_points: h.end_points}))};
}

root.Engine = {GameError, START_POINTS, RIICHI_STICK, WINDS, WIND_KANJI, LEAGUES, FORMATS, WIN_FORMS, YAKU, YAKU_ROWS, VALID_FU, WAIT_LABELS, PAIR_LABELS,
  calcScore, calcFu, autoHan, autoFu, windKind, startEvent, replay, applyEvent, previewWin, publicState, suggestHan, verification, amendPreview, winEditContext, flowFingerprint, generateMemo, memoWarnings, extData, handLabel};
if (typeof module !== "undefined" && module.exports) module.exports = root.Engine;
})(typeof self !== "undefined" ? self : globalThis);
