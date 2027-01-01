"use strict";
// 対局入力PWA(オフライン)。状態の正は「操作の列」で、端末の localStorage に保存する。通信は一切しない。
// 5003の開発用プロトタイプ(サーバー保存)とは別物で、保存キーも別(c01pwa:)。
const E = Engine;
// 画面に表示するアプリの版(公開する機能の版)。sw.js のキャッシュ識別子(CACHE)とは別物で、ファイルだけ直して再配布するときは CACHE だけ上げ、機能の版を上げるときだけここを変える。
const APP_VERSION = "v7";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const fmt = (n) => (n < 0 ? "−" : "") + Math.abs(n).toLocaleString("ja-JP");
const sg = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n).toLocaleString("ja-JP");
const rid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9_-]/g, "");

const hexId = () => { const a = new Uint8Array(6); (crypto.getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = Math.floor(Math.random() * 256); })); return [...a].map((b) => b.toString(16).padStart(2, "0")).join(""); };
// 通常戦の4人の名前は、公開するプログラムには入れず、利用者がこの端末で設定する(端末内に保存)
const FAMILY_KEY = "c01pwa:v1:family";
const NAME_RE = /^[^\s\d、,・]{1,6}$/;
// 交流戦の候補(登録済み参加者)。将来はC01の参加者マスタから取り込む。いまは端末内の一覧(追加・削除できる)
const GUESTS_KEY = "c01pwa:v1:guests";
const PREFIX = "c01pwa:v1:game:";

// ---------------------------------------------------------------- 端末内保存(localStorage。書いたあと読み戻して確認する)
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return localStorage.getItem(k) === v; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  keys() { const o = []; try { for (let i = 0; i < localStorage.length; i++) o.push(localStorage.key(i)); } catch (e) {} return o; },
};
const Store = {
  load(id) { const t = LS.get(PREFIX + id); if (!t) return null; try { return JSON.parse(t); } catch (e) { return null; } },
  save(doc) { doc.updated_at = new Date().toISOString(); return LS.set(PREFIX + doc.id, JSON.stringify(doc)); },
  list() {
    const out = [];
    for (const k of LS.keys()) if (k.startsWith(PREFIX)) {
      const d = this.load(k.slice(PREFIX.length)); if (!d) continue;
      try { const s = E.replay(d.events); out.push({id: d.id, updated_at: d.updated_at, label: E.handLabel(s), finished: s.finished, players: s.players,
        league_label: E.LEAGUES[s.league_type], format_label: E.FORMATS[s.format], start_op: d.start_op, date: s.date, section: s.section}); }
      catch (e) { out.push({id: d.id, updated_at: d.updated_at, broken: true, players: [], label: "(読み込めません)"}); }
    }
    return out.sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
  },
};

let doc = null, state = null, screen = "home", err = "", sheet = null, home = [];
let saveFailed = false, persisted = null, swStatus = "確認中";
let startForm = null, setForm = null, setFrom = "home", lastView = "";

function banner() {
  const b = $("#banner");
  if (saveFailed) { b.hidden = false; b.textContent = "端末への保存に失敗しています。この画面を閉じる前に「メモ」→「バックアップをコピー」で記録を退避してください。"; }
  else b.hidden = true;
}
function toast(msg, ms = 2200) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms); }
function persist() { saveFailed = !Store.save(doc); banner(); return !saveFailed; }

function setDoc(d) {
  doc = d; state = E.publicState(E.replay(d.events)); LS.set("c01pwa:v1:last", d.id);
}
// 操作を1つ適用して保存する(検証→保存。不正な操作は保存しない。保存に失敗したら画面の状態を元に戻して通知する)
function commit(event) {
  const prev = JSON.stringify(doc);
  try {
    const events = doc.events.concat([event]);
    const st = E.replay(events);            // 検証
    doc.events = events; doc.rev++;
    if (!persist()) { doc = JSON.parse(prev); toast("保存に失敗したため操作を取り消しました", 4000); return false; }
    state = E.publicState(st); err = ""; sheet = null; return true;
  } catch (e) { if (!(e instanceof E.GameError)) throw e; doc = JSON.parse(prev); err = e.message; if (sheet) sheet.err = e.message; return false; }
}
function undo() {
  if (doc.events.length <= 1) return;
  const prev = JSON.stringify(doc), removed = doc.events[doc.events.length - 1];
  doc.events = doc.events.slice(0, -1); doc.undo_log.push({event: removed, at: new Date().toISOString()}); doc.rev++;
  if (!persist()) { doc = JSON.parse(prev); toast("保存に失敗したため取り消せませんでした", 4000); return; }
  state = E.publicState(E.replay(doc.events));
  toast(`取り消しました(${describe(removed)})`);
}
function describe(e) {
  return ({riichi: `${e.player}の立直`, riichi_cancel: `${e.player}の立直解除`, win: e.extra_wins && e.extra_wins.length ? `${e.winner}・${e.extra_wins[0].winner}のダブロン` : `${e.winner}の${e.win_type === "ron" ? "ロン" : "ツモ"}`, draw: "流局", format: `${E.FORMATS[e.format]}への変更`, amend: e.op === "win_edit" ? `${e.seq}局目の和了内容の修正` : `${e.seq}局目の立直${e.op === "riichi_add" ? "追加" : "解除"}の修正(${e.player})`, check: "点数確認", finish: "対局終了"})[e.type] || "操作";
}
function newGame(form) {
  const dup = Store.list().find((g) => g.start_op === form.op);        // 同じ開始操作(二重タップ・再送)では作らない
  if (dup) { setDoc(Store.load(dup.id)); return true; }
  const reg = family();
  if (!reg) throw new E.GameError("先に通常戦の4人の名前を設定してください");
  const ev = E.startEvent(form.league, form.format, form.players, {date: form.date, section: form.section, regulars: reg});
  const d = {id: hexId(), start_op: form.op, rev: 1, created_at: new Date().toISOString(), events: [ev], undo_log: []};
  if (!Store.save(d)) { saveFailed = true; banner(); throw new E.GameError("端末への保存に失敗しました(プライベートブラウズや容量・設定を確認してください)"); }
  setDoc(d); return true;
}

// ---------------------------------------------------------------- 画面
function render() {
  $("#app").innerHTML = screen === "home" ? homeView() : screen === "start" ? startView() : screen === "settings" ? settingsView() : gameView();
  const sh = $("#sheet"), bg = $("#sheet-bg");
  if (sheet) { sh.innerHTML = sheetView(); sh.hidden = false; bg.hidden = false; } else { sh.hidden = true; bg.hidden = true; sh.innerHTML = ""; }
  const view = sheet ? sheet.kind + (sheet.edit ? ":edit" : "") : "";
  if (view !== lastView && lastView !== "fu:edit" && (view === "amend" || view === "win:edit")) sh.scrollTop = 0;
  lastView = view;
  $("#ver").textContent = APP_VERSION; $("#ver").hidden = screen === "home"; $("#app").classList.toggle("withver", screen !== "home");   // ホームでは本文の末尾(右下)、ほかの画面は右上の余白に出す
  banner();
}
const errBox = (e) => (e ? `<div class="err" role="alert">${esc(e)}</div>` : "");
const family = () => { try { const a = JSON.parse(LS.get(FAMILY_KEY) || "null");
  return Array.isArray(a) && a.length === 4 && a.every((x) => typeof x === "string" && NAME_RE.test(x)) && new Set(a).size === 4 ? a : null; } catch (e) { return null; } };
const guests = () => { try { return JSON.parse(LS.get(GUESTS_KEY) || "[]").filter((x) => typeof x === "string"); } catch (e) { return []; } };

function homeView() {
  const list = home.map((g) => `<div class="gitem"><button class="gopen" data-act="open" data-v="${g.id}">
    <b>${esc(g.league_label || "")}${g.format_label ? "・" + esc(g.format_label) : ""}</b> ${g.finished ? "(終了)" : g.broken ? esc(g.label) : "進行中・" + esc(g.label)}${g.section ? ` 第${g.section}節` : ""}<br><span class="sub">${esc(g.date || "")} ${esc(g.players.join(" / "))}</span></button>
    <button class="gdel danger" data-act="ask-delete" data-v="${g.id}" aria-label="この対局を削除">削除</button></div>`).join("");
  return `<h1>対局入力</h1>${errBox(err)}
    ${family() ? "" : '<div class="advice">はじめに、通常戦で使う4人の名前を設定してください。</div>'}
    <button class="primary" data-act="to-start" style="width:100%;min-height:64px;font-size:18px">新しい対局を始める</button>
    <h2>この端末に保存されている対局</h2>${list ? '<p class="sub">進行中の対局をタップすると続きから再開できます。</p>' : ""}${list || '<p class="sub">まだありません</p>'}
    <h2>通常戦の4人</h2><div class="row"><button data-act="to-settings">${family() ? esc(family().join(" / ")) + "(変更)" : "名前を設定する"}</button></div>
    <h2>バックアップ</h2><div class="row"><button data-act="sheet-backup">全対局をコピー/復元</button></div>
    <p class="status">保存先: この端末のブラウザ内(通信しません)。オフライン起動: ${esc(swStatus)}。${persisted === true ? "消去されにくい保存: 許可済み。" : persisted === false ? "消去されにくい保存: 未許可(ホーム画面に追加すると安定します)。" : ""}<br>
    ブラウザのデータ消去・「履歴とWebサイトデータを消去」・長期間の未使用で記録が消えることがあります。対局が終わったら必ずメモをコピーしてください。</p>
    <p class="ver-home" aria-label="アプリの版">${APP_VERSION}</p>`;
}

function startView() {
  const fam = family() || [], f = startForm, cat = f.league === "regular" ? fam : fam.concat(guests().filter((g) => !fam.includes(g)));
  const btn = (a, v, label, on) => `<button class="${on ? "sel" : ""}" data-act="${a}" data-v="${v}">${label}</button>`;
  const picks = cat.map((p) => { const i = f.players.indexOf(p);
    return `<button class="${i >= 0 ? "sel" : ""}" data-act="pick" data-v="${esc(p)}">${i >= 0 ? ["①起家", "②", "③", "④"][i] + " " : ""}${esc(p)}</button>`; }).join("");
  return `<h1>対局を始める</h1>${errBox(err)}
    <h2>区分</h2><div class="row">${Object.entries(E.LEAGUES).map(([k, v]) => btn("league", k, v, f.league === k)).join("")}</div>
    <h2>形式</h2><div class="row">${Object.entries(E.FORMATS).map(([k, v]) => btn("format", k, v, f.format === k)).join("")}</div>
    <p class="sub">${f.format === "tonpu" ? "東風戦: 東場(東4局)で終了します。東場のうちは、対局中に半荘戦へ変更できます。" : "半荘戦: 東場・南場(南4局)で終了します。東場のうちは、対局中に東風戦へ変更できます。"}</p>
    <h2>対局日・節</h2><div class="row"><input type="date" data-in="date" value="${esc(f.date)}"><input type="number" inputmode="numeric" min="1" data-in="section" placeholder="第◯節" value="${f.section ?? ""}"></div>
    <h2>席順(起家から順にタップ)</h2><div class="grid2">${picks}</div>
    ${f.league === "exchange" ? `<div class="row" style="margin-top:8px"><input type="text" data-in="guest" placeholder="交流戦の参加者を追加(6文字以内)" style="font:inherit;min-height:48px;border-radius:12px;border:2px solid var(--line);padding:0 8px;background:var(--card);color:var(--ink)"><button data-act="add-guest" style="flex:0 0 auto">追加</button></div>` : ""}
    <p class="sub">もう一度タップすると外れます。節番号はC01のメモに必要です。</p>
    <div class="row sticky"><button data-act="to-home">戻る</button><button class="primary" data-act="create" ${f.players.length === 4 && f.section ? "" : "disabled"}>開始</button></div>`;
}

function settingsView() {
  const f = setForm, ph = (i) => `プレイヤー${i + 1}`;
  return `<h1>通常戦の4人</h1>${errBox(err)}
    <p class="sub">通常戦に出る4人の名前を入力してください(6文字以内。数字・空白・区切り文字は使えません)。名前はこの端末にだけ保存され、通信しません。C01のメモとして読み込むには、C01に登録されている名前と同じ表記にしてください。</p>
    ${f.names.map((n, i) => `<div style="margin:6px 0"><input type="text" data-set="${i}" value="${esc(n)}" placeholder="${ph(i)}" maxlength="6" autocomplete="off" style="font:inherit;min-height:48px;width:100%;border-radius:12px;border:2px solid var(--line);padding:0 8px;background:var(--card);color:var(--ink)"></div>`).join("")}
    ${family() ? '<p class="sub">名前を変えても、保存済みの対局の参加者名・メモは変わりません(新しく始める対局から反映されます)。</p>' : ""}
    <div class="row sticky"><button data-act="to-home">戻る</button><button class="primary" data-act="save-settings">保存</button></div>`;
}

function gameView() {
  const s = state;
  const cards = s.players.map((p) => {
    const ri = s.riichi.indexOf(p), pts = s.points[p];
    return `<button class="pcard ${p === s.dealer ? "dealer" : ""} ${ri >= 0 ? "riichi" : ""}" data-act="riichi" data-v="${esc(p)}" ${s.finished ? "disabled" : ""} ${ri >= 0 ? `aria-pressed="true" aria-label="${esc(p)} 立直済み(タップで解除)"` : ""}>
      ${ri >= 0 ? `<span class="badge">立直 ${ri + 1}</span>` : ""}<span class="wind">${p === s.dealer ? "親・" : ""}${E.WIND_KANJI[s.seat_winds[p]]}家</span><span class="name">${esc(p)}</span>
      <span class="pts ${pts < 0 ? "neg" : ""}">${fmt(pts)}</span>${ri >= 0 && !s.finished ? '<span class="hint">もう一度タップで解除</span>' : ""}</button>`; }).join("");
  const rh = s.riichi.length ? s.riichi.map((p, i) => `<span class="sub">${i + 1}. ${esc(p)}${i === 0 ? "(先制)" : "(追っかけ)"}</span>`).join(" → ") : '<span class="sub">立直なし(カードをタップで立直。間違えたらもう一度タップで解除)</span>';
  const adv = s.advice.map((a) => `<div class="advice">${esc(a.message)}${a.code === "east_check" ? ' <button data-act="sheet-check" style="min-height:40px">点数確認</button>' : ""}</div>`).join("");
  const canSwitch = !s.finished && s.round_wind === "E", target = s.format === "hanchan" ? "tonpu" : "hanchan";
  const fmtNote = s.finished ? "" : canSwitch ? `東場のうちは${E.FORMATS[target]}へ変更できます(間違えたら「取り消し」で戻せます)` : "南場以降は形式を変更できません";
  const fbtn = (f) => s.format === f ? `<button class="sel" data-act="noop" aria-pressed="true" ${s.finished ? "disabled" : ""}>${E.FORMATS[f]}</button>`
    : `<button data-act="to-format" data-v="${f}" aria-pressed="false" ${canSwitch ? "" : "disabled"}>${E.FORMATS[f]}</button>`;
  const fmtCtl = `<div class="seg" role="group" aria-label="対局形式">${fbtn("hanchan")}${fbtn("tonpu")}</div><div class="sub" style="margin:4px 0 8px">${esc(fmtNote)}</div>`;
  const last = s.hands.slice(-5).reverse().map(handRow).join("");
  return `${errBox(err)}
    <div class="head"><div><div class="big">${esc(s.label)}</div><div class="small">${esc(s.league_label)}・${esc(s.format_label)}${s.format_changes.length ? "(途中変更)" : ""}・親 ${esc(s.dealer)}</div></div>
      <div style="text-align:right"><div class="small">供託</div><b>${fmt(s.pot)}</b></div></div>
    <div style="margin:8px 0">${fmtCtl}<div>${rh}</div></div>
    ${adv}${s.finished ? finishView(s) : ""}
    <div class="grid2">${cards}</div>
    <div class="row" style="margin-top:12px"><button class="primary" data-act="sheet-win" data-v="ron" ${s.finished ? "disabled" : ""}>ロン</button>
      <button class="primary" data-act="sheet-win" data-v="tsumo" ${s.finished ? "disabled" : ""}>ツモ</button>
      <button class="primary" data-act="sheet-draw" ${s.finished ? "disabled" : ""}>流局</button></div>
    <div class="row" style="margin-top:8px"><button data-act="undo" ${doc.events.length > 1 ? "" : "disabled"}>取り消し</button>
      <button data-act="sheet-check">点数確認</button><button data-act="sheet-finish" ${s.finished ? "disabled" : ""}>対局終了</button></div>
    <button class="primary" data-act="sheet-memo" style="width:100%;margin-top:8px">メモを出力(コピー)</button>
    <h2>直近の局</h2><div class="list">${last || '<div class="sub">まだありません</div>'}</div>
    <button data-act="sheet-hist" style="width:100%;margin-top:8px" ${s.hands.length ? "" : "disabled"}>局の履歴(全局を見る・過去局を修正)</button>
    ${s.finished ? "" : '<button data-act="save-leave" style="width:100%;margin-top:8px">一時保存して一覧へ</button><p class="sub">入力は操作のたびに自動で保存されています。ここを押すと保存を確認して一覧へ戻ります(終了にはなりません。一覧から続きを再開できます)。</p>'}
    <p class="sub"><a href="#" data-act="to-home">対局一覧へ</a></p>`;
}
function handRow(h) {
  const lab = `${E.WIND_KANJI[h.round_wind]}${h.hand_no}局${h.honba ? h.honba + "本場" : ""}`;
  let r;
  if (h.outcome === "draw") r = h.draw_kind === "nine_terminals" ? "九種九牌" : "荒牌流局";
  else if (h.extra && h.extra.length) r = `ダブロン(${esc(h.win.deal_in)}から) ` + [h.win].concat(h.extra.map((x) => x.win)).map((w) => `${esc(w.winner)} ${w.yakuman ? "役満" : w.han + "翻" + (w.fu ? w.fu + "符" : "")} ${esc(E.WIN_FORMS[w.win_form])}`).join(" / ");
  else { const w = h.win; r = `${esc(w.winner)} ${w.win_type === "ron" ? "ロン(" + esc(w.deal_in) + ")" : "ツモ"} ${w.yakuman ? "役満" : w.han + "翻" + (w.fu ? w.fu + "符" : "")} ${esc(E.WIN_FORMS[w.win_form])}`; }
  const d = Object.entries(h.delta).map(([p, v]) => `${esc(p)}${sg(v)}`).join(" ");
  return `<div><b>${lab}</b> ${r}${h.riichi.length ? `<br><span class="sub">立直: ${h.riichi.map(esc).join("→")}</span>` : ""}<br><span class="sub">${d}</span></div>`;
}
function finishView(s) {
  // 順位はC01(成績閲覧)と同じ規則: 実際の最終点が同じ人は同率順位(席順では決めない)。並びだけ起家に近い順。順位点・ポイントは計算しない(表示用)
  const f = s.finish, order = [...s.players].sort((a, b) => f.observed[b] - f.observed[a] || s.players.indexOf(a) - s.players.indexOf(b));
  const rankOf = (p) => 1 + order.filter((q) => f.observed[q] > f.observed[p]).length, tied = (p) => order.filter((q) => f.observed[q] === f.observed[p]).length > 1;
  return `<div class="list" style="margin:8px 0"><div><b>対局終了</b>(実際の最終点)</div>${order.map((p) => `<div>${rankOf(p)}位${tied(p) ? "(同率)" : ""} ${esc(p)} <b>${fmt(f.observed[p])}</b>${f.diff[p] ? ` <span class="neg">(計算値との差 ${sg(f.diff[p])})</span>` : ""}</div>`).join("")}
    <div>${f.match ? "計算値と一致しました" : '<span class="neg">計算値と一致しません。C01で確認が必要です(メモには実際の値を出力します)</span>'}${f.verification.ok ? "" : '<br><span class="neg">点数検証: ' + f.verification.problems.map(esc).join(" / ") + "</span>"}${f.kyotaku ? `<br><span class="sub">供託 ${fmt(f.kyotaku)} 点は最終点には加算していません(成績計算ではC01側でトップ者に加算します)</span>` : ""}</div>
    <div class="sub">間違えたら「取り消し」で再開できます。順位は表示用です(同点は同率。順位点・ポイントはC01で計算します)。</div></div>`;
}

// ---------------------------------------------------------------- シート
function sheetView() {
  return ({win: winSheet, draw: drawSheet, check: checkSheet, finish: finishSheet, fu: fuSheet, memo: memoSheet, backup: backupSheet, del: deleteSheet, hist: histSheet, histd: histDetailSheet, amend: amendSheet})[sheet.kind]();
}
const chipBtn = (a, v, label, on, extra = "") => `<button class="${on ? "sel" : ""}" data-act="${a}" data-v="${esc(v)}" ${extra}>${label}</button>`;
const sErr = () => errBox(sheet.err);
const COMMON_YAKU = ["門前清自摸和", "一発", "平和", "断么九", "一盃口", "白", "発", "中", "東", "南", "西", "北", "七対子", "三色同順", "一気通貫", "対々和", "混一色", "清一色"];
// 和了入力: 1人目は sheet.w、ダブロンの2人目は sheet.w2(sheet.dbl がオンのときだけ使う。オフにしても入力値は保持し、送信はしない)。
// 押したボタンの data-k(0/1)が、操作対象(1人目/2人目)。ダブロンでなければ常に1人目。
const activeWs = () => (sheet.dbl && sheet.w2 ? [sheet.w, sheet.w2] : [sheet.w]);
const cw = () => (sheet.k === 1 && sheet.dbl && sheet.w2 ? sheet.w2 : sheet.w);
const blankW = (type) => ({win_type: type, winner: null, deal_in: null, win_form: null, yaku: [], han: null, fu: null, yakuman: 0, dora: {omote: 0, ura: 0, aka: 0}, fu_detail: null, han_manual: false, fu_manual: false});
// 和了入力画面が基準にする状態。通常は現在の局。過去局の修正では「対象局の和了直前」の状態に、選んだ和了者(ダブロンは2人)の立直の有無を反映したもの
function wState() {
  if (!sheet || !sheet.edit) return state;
  const {base, rs} = sheet.edit; let r = base.riichi.slice();
  activeWs().forEach((w, i) => { if (!w.winner) return; if (rs[i]) { if (!r.includes(w.winner)) r.push(w.winner); } else r = r.filter((x) => x !== w.winner); });
  return Object.assign({}, base, {riichi: r});
}
// この和了(ロン/ツモ・和了形態・和了者)で選べる役か。風牌は、和了者の場風・自風だけ(和了者が未選択のあいだは全部)
function yakuOk(n, w) {
  const y = E.YAKU[n];
  if (y.winType && y.winType !== w.win_type) return false;
  if (w.win_form === "open" && y.open === null) return false;
  if ((y.needsRiichi || n === "立直" || n === "ダブル立直") && w.win_form !== "riichi") return false;
  if (y.wind && w.winner && E.windKind(wState(), w.winner, n) === "none") return false;
  return true;
}
const yakuLabel = (n, w) => { const k = E.YAKU[n].wind && w.winner ? E.windKind(wState(), w.winner, n) : null; return esc(n) + (k ? `(${{round: "場", seat: "自", double: "連"}[k]})` : ""); };
// 和了入力の自動項目(立直形態・裏ドラ・選べない役の除去・翻数・符)を、和了者1人分の現在の入力に合わせる。手動で選んだ翻数・符は上書きしない。
function syncAuto(w) {
  const s = wState(), riichi = !!w.winner && s.riichi.includes(w.winner);
  if (riichi) w.win_form = "riichi"; else if (w.win_form === "riichi") w.win_form = null;
  if (!riichi) w.dora.ura = 0;
  w.yaku = w.yaku.filter((n) => yakuOk(n, w));
  const ah = w.ah = E.autoHan(s, w);
  if (!w.han_manual) {
    if (ah.status === "yakuman") { w.yakuman = 1; w.han = null; } else { w.yakuman = 0; w.han = ah.status === "ok" ? ah.han : null; }
  }
  const af = w.af = E.autoFu(w);
  if (!w.fu_manual) {
    if (af) { w.fu = af.fu; w.fu_detail = {items: af.items, raw: af.raw, input: {auto: af.auto}}; } else { w.fu = null; w.fu_detail = null; }
  }
}

// 和了者1人分の入力欄(和了形態・役・ドラ・翻数・符)。k=0/1 は押したボタンから対象を決める data-k
function winFields(w, k) {
  const s = wState(), ah = w.ah, af = w.af, ed = sheet.edit, ron = w.win_type === "ron";
  const riichi = w.winner && s.riichi.includes(w.winner);
  const cb = (a, v, label, on, extra = "") => chipBtn(a, v, label, on, `data-k="${k}" ${extra}`);
  let h = `<h2>和了形態</h2><div class="chips">${riichi ? chipBtn("noop", "", "立直(自動)", true) : ["dama", "open"].map((f) => cb("w-form", f, E.WIN_FORMS[f], w.win_form === f)).join("")}</div>`;
  // 修正では、選択中の役は折りたたんでいても必ず表示する(外せるように)
  const names = w.moreYaku ? E.YAKU_ROWS.map((r) => r[0]) : ed ? COMMON_YAKU.concat(w.yaku.filter((n) => !COMMON_YAKU.includes(n))) : COMMON_YAKU;
  h += `<h2>役</h2><div class="chips">${names.filter((n) => yakuOk(n, w)).filter((n) => n !== "立直").map((n) => cb("w-yaku", n, yakuLabel(n, w), w.yaku.includes(n))).join("")}
    <button data-act="w-more" data-k="${k}">${w.moreYaku ? "よく使う役だけ" : "その他の役…"}</button></div>`;
  const stp = (key, label, max) => `<div class="dora-row"><span class="dora-label">${label}</span><button data-act="w-dora" data-k="${k}" data-v="${key}:-1" aria-label="${label}を1枚減らす" ${w.dora[key] <= 0 ? "disabled" : ""}>−</button><b aria-label="${label} ${w.dora[key]}枚">${w.dora[key]}</b><button data-act="w-dora" data-k="${k}" data-v="${key}:1" aria-label="${label}を1枚増やす" ${w.dora[key] >= max ? "disabled" : ""}>＋</button></div>`;
  h += `<h2>ドラ</h2><div class="dora">${stp("omote", "表ドラ", 20)}${riichi ? stp("ura", "裏ドラ", 20) : ""}${stp("aka", "赤ドラ", 3)}</div>
    <p class="sub">槓ドラは表ドラ、槓裏ドラは裏ドラに含めます。裏ドラは立直和了のときだけです。</p>`;
  const autoLine = ah.status === "ok" ? `自動計算: 役${ah.yaku_han}翻 + ドラ${ah.dora_han}翻 = ${ah.han}翻` : ah.status === "yakuman" ? `自動計算: ${ah.note}` : ah.note;
  h += `<h2>翻数${w.han_manual ? ' <span class="sub">(手動)</span>' : ""}</h2><div class="sub" style="margin-bottom:6px">${esc(autoLine)}</div><div class="chips">${cb("w-han-auto", "", "自動", !w.han_manual)}${[...Array(13)].map((_, i) => i + 1).map((n) => cb("w-han", n, n === 13 ? "13+" : n, !w.yakuman && (n === 13 ? w.han >= 13 : w.han === n))).join("")}${cb("w-yakuman", "1", "役満", w.yakuman > 0)}</div>`;
  if (!w.yakuman && w.han && w.han < 5) {
    const others = E.VALID_FU.filter((f) => f !== 30 && f !== 40 && !(ron && f === 20));
    const forced = w.fu && ![30, 40].includes(w.fu), more = w.fuMore || forced;
    h += `<h2>符${w.fu_manual ? ' <span class="sub">(手動)</span>' : af ? ` <span class="sub">(自動: ${esc(af.label)})</span>` : ""}</h2>
      <div class="row fu-main">${[30, 40].map((f) => cb("w-fu", f, f + "符", w.fu === f)).join("")}</div>
      <div class="chips" style="margin-top:8px">${forced ? "" : cb("fu-more", "", more ? "その他を隠す" : "その他の符…", false)}<button data-act="fu-open" data-k="${k}">符計算…</button>${af && w.fu_manual ? cb("w-fu-auto", "", "自動に戻す", false) : ""}</div>
      ${more ? `<div class="chips" style="margin-top:8px">${others.map((f) => cb("w-fu", f, f, w.fu === f)).join("")}</div>` : ""}
      ${w.fu_detail && w.fu_detail.input && w.fu_detail.input.auto === undefined ? `<p class="sub">符計算の内訳: ${w.fu_detail.items.map((i) => esc(i[0]) + i[1]).join("・")}</p>` : ""}`;
  } else if (w.yakuman || (w.han && w.han >= 5)) h += `<p class="sub">${w.yakuman ? "役満" : "5翻以上"}は符の入力は不要です(符によって点数が変わりません)。</p>`;
  return h;
}

function winSheet() {
  const ed = sheet.edit, w = sheet.w, ron = w.win_type === "ron", dbl = !!sheet.dbl, ws = activeWs();
  let h;
  if (ed) h = editHead();
  else {
    const s = state, w2 = dbl ? sheet.w2 : null;
    h = `<h1>${ron ? "ロン" : "ツモ"}</h1>${sErr()}<h2>和了者${dbl ? "(1人目)" : ""}</h2><div class="chips">${s.players.filter((p) => !(w2 && w2.winner === p)).map((p) => chipBtn("w-winner", p, esc(p), w.winner === p, 'data-k="0"')).join("")}</div>`;
    if (ron) h += `<h2>放銃者${dbl ? "(2人共通)" : ""}</h2><div class="chips">${s.players.filter((p) => p !== w.winner && !(w2 && w2.winner === p)).map((p) => chipBtn("w-dealin", p, esc(p), w.deal_in === p)).join("")}</div>
      <label class="dblchk"><input type="checkbox" data-act="w-dbl" ${dbl ? "checked" : ""}> <span>ダブロン(2人が同じ人にロン)</span></label>`;
    if (dbl) h += `<h2>和了者(2人目)</h2><div class="chips">${s.players.filter((p) => p !== w.winner && p !== w.deal_in).map((p) => chipBtn("w-winner", p, esc(p), w2.winner === p, 'data-k="1"')).join("")}</div>`;
  }
  if (dbl) ws.forEach((x, i) => { h += `<h2 class="who">${i + 1}人目${x.winner ? ": " + esc(x.winner) : ""}の和了</h2>` + (x.winner ? winFields(x, i) : '<p class="sub">和了者を選ぶと、役・ドラ・翻・符の入力欄が出ます</p>'); });
  else h += winFields(w, 0);
  const ready = sheet.pv && !sheet.pvErr ? "" : "disabled";
  if (ed) h += `<h2>修正後のこの局の点数</h2>${previewView()}${sErr()}<div class="row sticky"><button data-act="wedit-back">やめる</button><button class="primary" data-act="wedit-check" ${ready}>修正内容を確認</button></div>`;
  else h += `<h2>点数</h2>${previewView()}<div class="row sticky"><button data-act="close">閉じる</button><button class="primary" data-act="w-submit" ${ready}>登録</button></div>`;
  return h;
}
// 修正画面の見出し: 変更できない項目(理由つき)と、和了者(ダブロンは2人それぞれ)の立直の切り替え
function editHead() {
  const ws = activeWs(), w = ws[0], {base, seq, rs, notes} = sheet.edit, h = state.hands[seq - 1], dbl = ws.length > 1;
  const who = ws.map((x) => esc(x.winner)).join("・");
  const riichiCtl = ws.map((x, i) => {
    const short = !base.riichi.includes(x.winner) && base.points[x.winner] < E.RIICHI_STICK;
    return `<h2>和了者(${esc(x.winner)})の立直</h2><div class="chips">${chipBtn("w-riichi", "1", "立直あり", rs[i], `data-k="${i}" ${short ? "disabled" : ""}`)}${chipBtn("w-riichi", "0", "立直なし", !rs[i], `data-k="${i}"`)}</div>
    ${short ? `<p class="sub">この局の時点で${esc(x.winner)}の持ち点が1,000点未満のため、立直は追加できません。</p>` : ""}`;
  }).join("");
  return `<h1>和了内容の修正: ${handName(h)}</h1><p class="sub">まだ保存していません。「修正内容を確認」で修正前後を確かめてから確定します。</p>
    <div class="list"><div><b>${dbl ? "ダブロン" : w.win_type === "ron" ? "ロン" : "ツモ"}</b> / 和了者 ${who}${w.win_type === "ron" ? " / 放銃者 " + esc(w.deal_in) : ""}<br>親 ${esc(h.dealer)}<br>
      <span class="sub">和了者・放銃者・ロン/ツモ${dbl ? "(ダブロンの2人とも)" : ""}・和了/流局・局順序・親・本場・連荘は変更できません(局の進み方や点数の受け渡し先が変わるため)。誤っている場合は「取り消し」でその局まで戻して入力し直してください。</span></div></div>
    ${riichiCtl}
    ${notes.map((n) => `<div class="advice">${esc(n)}</div>`).join("")}`;
}
function previewView() {
  if (sheet.pvErr) return `<div class="pv sub">${esc(sheet.pvErr)}</div>`;
  const p = sheet.pv; if (!p) return '<div class="pv sub">和了者・形態・翻・符を選ぶと点数を表示します</div>';
  const rows = Object.entries(p.moves).map(([n, v]) => `<div class="l"><span>${esc(n)}</span><b>${sg(v + (p.share[n] || 0))}</b></div>`).join("");
  const warns = p.warnings.map((x) => `<div class="advice">${esc(x)}</div>`).join("");
  if (p.wins.length > 1) {
    const one = (x) => `<div><b>${esc(x.win.winner)}</b>: ${x.level ? `<b>${esc(x.level)}</b> ` : ""}${x.win.yakuman ? "" : x.win.han + "翻" + (x.win.fu ? x.win.fu + "符" : "")} <span class="sub">(放銃者から ${fmt(x.payments.ron)} 点・本場込み)</span></div>`;
    return `<div class="pv"><b>ダブロン</b>${p.wins.map(one).join("")}
      <div class="sub">立直棒・供託 ${fmt(p.kyotaku_won)} 点は和了者2人で折半(各${fmt(p.wins[0].kyotaku_share)}点)。本場は各和了者に加算。立直の1,000点は支払い済み</div>${rows}${warns}</div>`;
  }
  return `<div class="pv">${p.level ? `<b>${esc(p.level)}</b> ` : ""}${p.win.yakuman ? "" : p.win.han + "翻" + (p.win.fu ? p.win.fu + "符" : "")}
    <div class="sub">立直棒・供託 ${fmt(p.kyotaku_won)} 点は和了者へ(立直の1,000点は支払い済み)</div>${rows}${warns}</div>`;
}
function drawSheet() {
  const s = state, d = sheet.d;
  return `<h1>流局</h1>${sErr()}<h2>荒牌流局(テンパイ/ノーテン)</h2><div class="list">${s.players.map((p) => `<div style="display:flex;gap:8px;align-items:center"><span style="flex:1"><b>${esc(p)}</b>${p === s.dealer ? " (親)" : ""}</span>
      ${chipBtn("d-t", p + ":1", "テンパイ", d[p] === true)}${chipBtn("d-t", p + ":0", "ノーテン", d[p] === false)}</div>`).join("")}</div>
    <div class="row" style="margin-top:8px"><button data-act="d-all" data-v="1">全員テンパイ</button><button data-act="d-all" data-v="0">全員ノーテン</button></div>
    <button class="primary" data-act="d-submit" style="width:100%;margin-top:10px" ${s.players.every((p) => typeof d[p] === "boolean") ? "" : "disabled"}>荒牌流局を登録</button>
    <h2>途中流局</h2><button data-act="d-nine" style="width:100%">九種九牌(罰符なし・親連荘)</button>
    <p class="sub">四風連打・四家立直・三家和などは未対応です。</p><div class="row sticky"><button data-act="close">閉じる</button></div>`;
}
const obsInputs = (s, o) => `<div class="list">${s.players.map((p) => `<div style="display:flex;gap:8px;align-items:center"><span style="flex:1"><b>${esc(p)}</b><br><span class="sub">アプリ: ${fmt(s.points[p])}</span></span>
  <input type="number" inputmode="numeric" step="100" data-obs="${esc(p)}" placeholder="実際" value="${o[p] ?? ""}" style="width:120px"></div>`).join("")}</div>`;
function checkSheet() {
  return `<h1>点数確認</h1>${sErr()}<p class="sub">アプリの持ち点と実際の点棒を見比べます。違う場合は実際の点数を入れて記録します(記録だけで、持ち点は自動では直しません)。</p>${obsInputs(state, sheet.o)}
    <div class="row sticky" style="margin-top:10px"><button data-act="close">閉じる</button><button data-act="c-ok">全員一致</button><button class="primary" data-act="c-submit">入力値で記録</button></div>`;
}
function finishSheet() {
  return `<h1>対局終了</h1>${sErr()}<p class="sub">4人の<b>実際の持ち点</b>を入力してください。計算値と照合し、メモの最終点には実際の値を出力します。</p>${obsInputs(state, sheet.o)}
    <div class="row sticky" style="margin-top:10px"><button data-act="close">閉じる</button><button data-act="f-same">計算値と同じ</button><button class="primary" data-act="f-submit">終了する</button></div>`;
}
function fuSheet() {
  const f = sheet.fc, w = cw(), open = w.win_form === "open";
  const sel = (id, opts, val) => `<select data-fc="${id}">${opts.map(([v, l]) => `<option value="${v}" ${String(val) === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  const melds = f.melds.map((m, i) => `<div class="list" style="margin-bottom:6px"><div><b>面子${i + 1}</b><div class="row">${sel(`m${i}.kind`, [["seq", "順子"], ["trip", "刻子"], ["kan", "槓子"]], m.kind)}
    ${sel(`m${i}.open`, m.kind === "seq" ? [["false", "門前"], ["true", "副露"]] : [["false", "暗(門前)"], ["true", "明(副露)"]], m.open)}${m.kind !== "seq" ? sel(`m${i}.yao`, [["false", "中張牌"], ["true", "么九牌"]], m.yao) : ""}</div>
    ${m.kind === "trip" && f.wait === "shanpon" && w.win_type === "ron" ? `<label class="sub"><input type="checkbox" data-fc="m${i}.completed" ${m.completed ? "checked" : ""}> ロンで完成した刻子</label>` : ""}</div></div>`).join("");
  return `<h1>符計算</h1>${sErr()}<p class="sub">${w.win_type === "ron" ? "ロン" : "ツモ"}・${open ? "副露" : "門前"}で計算します。連風牌の雀頭は4符。</p>
    <label><input type="checkbox" data-fc="chiitoi" ${f.chiitoi ? "checked" : ""}> 七対子(25符)</label>
    ${f.chiitoi ? "" : `<h2>待ち</h2>${sel("wait", Object.entries(E.WAIT_LABELS), f.wait)}<h2>雀頭</h2>${sel("pair", Object.entries(E.PAIR_LABELS), f.pair)}<h2>面子</h2>${melds}`}
    ${sheet.fcRes ? `<div class="pv"><b>${sheet.fcRes.fu}符</b> <span class="sub">(切り上げ前 ${sheet.fcRes.raw})</span><div class="sub">${sheet.fcRes.items.map((i) => esc(i[0]) + " " + i[1]).join(" / ")}</div></div>` : ""}
    <div class="row sticky" style="margin-top:10px"><button data-act="fu-back">戻る</button><button data-act="fu-calc">計算</button><button class="primary" data-act="fu-use" ${sheet.fcRes ? "" : "disabled"}>この符を使う</button></div>`;
}
function memoSheet() {
  const warns = E.memoWarnings(state, family()), memo = E.generateMemo(state);
  return `<h1>メモ出力</h1>${warns.length ? warns.map((w) => `<div class="advice">${esc(w)}</div>`).join("") : '<div class="pv">既存C01で警告なく解析できる形式です</div>'}
    <h2>C01用メモ(iPhoneのメモに貼り付け)</h2><textarea class="memo" readonly data-sel>${esc(memo)}</textarea>
    <button class="primary" data-act="copy-memo" style="width:100%;margin-top:8px">メモをコピー</button>
    <h2>別データ(メモに入れられない情報)</h2><p class="sub">和了形態・符の内訳・東風変更・点数確認の記録。C01のメモには入れません。必要なら控えとしてコピーしてください。</p>
    <button data-act="copy-ext" style="width:100%">拡張データをコピー</button>
    <h2>バックアップ</h2><button data-act="copy-backup" style="width:100%">この対局の記録(復元用)をコピー</button>
    <div class="row sticky" style="margin-top:10px"><button data-act="close">閉じる</button></div>`;
}
// ---- 局の履歴(replay の hands[] をそのまま表示)と、過去局の立直の修正
const handName = (h) => `${E.WIND_KANJI[h.round_wind]}${h.hand_no}局${h.honba ? h.honba + "本場" : ""}`;
const yakuText = (w) => w.yaku.length ? w.yaku.map(esc).join("・") : "なし";
const doraText = (d) => `表${d.omote}・裏${d.ura}・赤${d.aka}`;
const hanText = (w) => w.yakuman ? (w.yakuman > 1 ? `${w.yakuman}倍役満` : "役満") : `${w.han}翻` + (w.fu ? `${w.fu}符` : "");
const payText = (p) => p.ron !== undefined ? `${fmt(p.ron)}` : p.each !== undefined ? `${fmt(p.each)}オール` : `親 ${fmt(p.dealer)}・子 ${fmt(p.child)}`;
const amendText = (a) => a.op === "win_edit" ? `和了内容を修正${[a].concat(a.extra || []).filter((x) => x.riichi).map((x) => `(${a.extra ? esc(x.player) + "の" : "和了者の"}立直を${x.riichi === "add" ? "追加" : "解除"})`).join("")}` : `${esc(a.player)}の立直を${a.op === "riichi_add" ? "追加" : "解除"}`;
function resultText(h) {
  if (h.outcome === "draw") return h.draw_kind === "nine_terminals" ? "九種九牌(流局)" : `荒牌流局(テンパイ: ${Object.keys(h.tenpai).filter((p) => h.tenpai[p]).map(esc).join("・") || "なし"})`;
  const w = h.win;
  if (h.extra && h.extra.length) return `ダブロン(${esc(w.deal_in)}から) ` + [w].concat(h.extra.map((x) => x.win)).map((x) => `${esc(x.winner)} ${hanText(x)}`).join(" / ");
  return `${esc(w.winner)} ${w.win_type === "ron" ? "ロン(" + esc(w.deal_in) + "から)" : "ツモ"} ${w.yakuman ? "役満" : w.han + "翻" + (w.fu ? w.fu + "符" : "")}`;
}
function histSheet() {
  const s = state, rows = s.hands.map((h) => `<button class="hrow" data-act="hist-open" data-v="${h.seq}">
    <b>${handName(h)}</b>${h.amended ? ' <span class="tag">修正あり</span>' : ""} ${resultText(h)}<br>
    <span class="sub">立直: ${h.riichi.length ? h.riichi.map(esc).join("→") : "なし"} / 点数移動: ${s.players.map((p) => esc(p) + sg(h.delta[p])).join(" ")}</span><br>
    <span class="sub">局終了時: ${s.players.map((p) => esc(p) + " " + fmt(h.end_points[p])).join(" ")} / 供託 ${fmt(h.kyotaku_after)}</span></button>`).join("");
  return `<h1>局の履歴</h1>${sErr()}<p class="sub">終わった局の一覧です。タップで詳細を見られます${s.finished ? "" : "。立直や役・ドラなどの入力漏れ・押し間違いは、詳細から修正できます"}。</p>
    <div class="hlist">${rows}</div><div class="row sticky" style="margin-top:10px"><button data-act="close">閉じる</button></div>`;
}
function histDetailSheet() {
  const s = state, h = s.hands[sheet.seq - 1];
  if (!h) return `<h1>局の履歴</h1><div class="err">この局は見つかりません</div><div class="row sticky"><button data-act="hist-back">一覧へ</button></div>`;
  const winners = h.win ? [h.win].concat((h.extra || []).map((x) => x.win)).map((w) => w.winner) : [];
  const rows = s.players.map((p, i) => {
    const on = h.riichi.includes(p), op = on ? "riichi_remove" : "riichi_add";
    if (s.finished) return "";
    if (winners.includes(p)) return `<div class="arow"><span>${esc(p)}: ${on ? "立直済み" : "立直なし"}</span><span class="sub">和了者本人の立直は、役・裏ドラ・翻数と連動するため「和了内容を修正」で変更します</span></div>`;
    return `<div class="arow"><span>${esc(p)}: ${on ? "立直済み" : "立直なし"}</span><button data-act="amend-ask" data-v="${op}:${i}">${on ? "立直を解除する" : "立直を追加する"}</button></div>`;
  }).join("");
  const history = s.amendments.filter((a) => a.seq === h.seq);
  return `<h1>${handName(h)}の詳細</h1>${sErr()}
    <div class="list"><div><b>結果</b> ${resultText(h)}</div>
      <div><b>親</b> ${esc(h.dealer)} / <b>立直</b> ${h.riichi.length ? h.riichi.map(esc).join("→") : "なし"}${h.amended ? ' <span class="tag">修正あり</span>' : ""}</div>
      ${h.win ? (h.extra && h.extra.length ? [{win: h.win, payments: h.payments}].concat(h.extra).map((x, i) => `<div><b>${i + 1}人目の和了: ${esc(x.win.winner)}</b>(ダブロン)<br><b>和了形態</b> ${esc(E.WIN_FORMS[x.win.win_form])}<br><b>役</b> ${yakuText(x.win)}<br><b>ドラ</b> ${doraText(x.win.dora)}<br><b>翻・符</b> ${hanText(x.win)} / <b>支払い</b> ${payText(x.payments)}(本場込み)</div>`).join("")
        : `<div><b>和了形態</b> ${esc(E.WIN_FORMS[h.win.win_form])}<br><b>役</b> ${yakuText(h.win)}<br><b>ドラ</b> ${doraText(h.win.dora)}<br><b>翻・符</b> ${hanText(h.win)} / <b>支払い</b> ${payText(h.payments)}</div>`) : ""}
      <div><b>点数移動</b><br>${s.players.map((p) => esc(p) + " " + sg(h.delta[p])).join(" / ")}</div>
      <div><b>局の開始時</b> ${s.players.map((p) => esc(p) + " " + fmt(h.start_points[p])).join(" / ")}<br><b>局の終了時</b> ${s.players.map((p) => esc(p) + " " + fmt(h.end_points[p])).join(" / ")}</div>
      <div><b>供託</b> 開始時 ${fmt(h.kyotaku_before)} → 終了時 ${fmt(h.kyotaku_after)}</div></div>
    ${history.length ? `<div class="sub" style="margin-top:6px">この局の修正: ${history.map(amendText).join("、")}</div>` : ""}
    <h2>和了内容の修正</h2>${s.finished ? '<p class="sub">終了済みの対局は修正できません。</p>' : h.win ? '<button data-act="wedit-open" style="width:100%">和了内容を修正(役・ドラ・翻・符・和了者の立直)</button>' : '<p class="sub">流局の局には和了内容がありません。和了/流局の変更はできません。</p>'}
    <h2>立直の修正</h2>${s.finished ? '<div class="advice">終了済みの対局は修正できません。「取り消し」で再開してから修正してください。</div>' : `<p class="sub">この局の立直者を追加・解除します。確定の前に、修正前後の点数を確認できます(局の進み方が変わる修正はできません)。</p><div class="list">${rows}</div>`}
    <div class="row sticky" style="margin-top:10px"><button data-act="hist-back">一覧へ</button><button data-act="close">閉じる</button></div>`;
}
const fdText = (d) => d && Array.isArray(d.items) ? d.items.map((i) => esc(i[0]) + esc(i[1])).join("・") : "なし";
const riichiText = (a) => a.length ? a.map(esc).join("→") : "なし";
// 和了内容の修正前後(対象局)。変わる項目に「変更」を付ける(ダブロンは和了者ごと)
function winDiff(t) {
  const a = t.win_before, b = t.win_after, ax = a.extra || [], bx = b.extra || [], dbl = ax.length > 0;
  const fmtRow = ([k, x, y, same]) => { const eq = same ?? x === y; return `<div><b>${k}</b>${eq ? "" : ' <span class="tag">変更</span>'}<br>${eq ? x : `<span class="sub">前:</span> ${x}<br><span class="sub">後:</span> <b>${y}</b>`}</div>`; };
  const per = (ta, tb) => [
    ["和了形態", E.WIN_FORMS[ta.win.win_form], E.WIN_FORMS[tb.win.win_form]],
    ["役", yakuText(ta.win), yakuText(tb.win), ta.win.yaku.slice().sort().join() === tb.win.yaku.slice().sort().join()],
    ["ドラ", doraText(ta.win.dora), doraText(tb.win.dora)],
    ["翻・符", hanText(ta.win), hanText(tb.win)],
    ["支払い(本場込み)", payText(ta.payments), payText(tb.payments)],
    ...(JSON.stringify(ta.win.fu_detail) === JSON.stringify(tb.win.fu_detail) ? [] : [["符計算の内訳", fdText(ta.win.fu_detail), fdText(tb.win.fu_detail), false]]),
  ];
  const added = (ta, tb) => tb.win.yaku.filter((n) => !ta.win.yaku.includes(n)), removed = (ta, tb) => ta.win.yaku.filter((n) => !tb.win.yaku.includes(n));
  const yakuChange = (ta, tb) => { const ad = added(ta, tb), rm = removed(ta, tb);
    return ad.length || rm.length ? `<div class="sub">${ad.length ? "追加した役: " + ad.map(esc).join("・") : ""}${ad.length && rm.length ? "<br>" : ""}${rm.length ? "削除した役: " + rm.map(esc).join("・") : ""}</div>` : ""; };
  const pairs = [[a, b]].concat(ax.map((x, i) => [x, bx[i]]));
  const body = pairs.map(([ta, tb]) => `${dbl ? `<div class="who"><b>${esc(ta.win.winner)}の和了</b></div>` : ""}${per(ta, tb).map(fmtRow).join("")}${yakuChange(ta, tb)}`).join("");
  const shared = [["立直者", riichiText(t.riichi_before), riichiText(t.riichi_after)], ["供託・立直棒の受取", fmt(a.kyotaku_won), fmt(b.kyotaku_won)]].map(fmtRow).join("");
  const what = dbl ? `ダブロン(${esc(a.win.deal_in)}から) ${[a].concat(ax).map((x) => esc(x.win.winner)).join("・")}` : `${esc(a.win.winner)}の${a.win.win_type === "ron" ? "ロン(" + esc(a.win.deal_in) + "から)" : "ツモ"}`;
  return `<div class="list"><div><b>${esc(t.label)}</b>: ${what}<br>
    <span class="sub">和了者・放銃者・ロン/ツモは変わりません</span></div>${body}${shared}</div>
    ${b.warnings.map((x) => `<div class="advice">${esc(x)}</div>`).join("")}`;
}
function amendSheet() {
  const pv = sheet.pv, t = pv.target, ev = sheet.ev, s = state;
  const pl = (h) => s.players.map((p) => esc(p) + " " + fmt(h.end_points[p])).join(" / ");
  return `<h1>修正の確認</h1>${sErr()}
    <div class="advice"><b>まだ保存していません。</b>「確定する」を押すと保存されます(確定後も「取り消し」で戻せます)。</div>
    <h2>変更内容</h2>${ev.op === "win_edit" ? winDiff(t) : `<div class="list"><div><b>${esc(t.label)}</b>: ${esc(ev.player)}の立直を<b>${ev.op === "riichi_add" ? "追加" : "解除"}</b><br>
      <span class="sub">立直者 ${riichiText(t.riichi_before)} → ${riichiText(t.riichi_after)}</span></div></div>`}
    <div class="pv" style="margin-top:8px">局進行(局順序・親・本場・和了/流局・連荘)は変わりません。</div>
    <h2>今の持ち点・供託の変化</h2><div class="pv">${s.players.map((p) => { const d = pv.points[p]; return `<div class="l"><span>${esc(p)}</span><span>${fmt(d.before)} → <b>${fmt(d.after)}</b> ${d.after !== d.before ? `<span class="${d.after < d.before ? "neg" : ""}">(${sg(d.after - d.before)})</span>` : ""}</span></div>`; }).join("")}
      <div class="l"><span>供託(場に出ている点棒)</span><span>${fmt(pv.pot.before)} → <b>${fmt(pv.pot.after)}</b></span></div></div>
    <h2>局ごとの点数の変化</h2><div class="list">${pv.hands.length ? pv.hands.map((c) => `<div><b>${esc(c.label)}</b>(${c.seq}局目)<br>
      <span class="sub">点数移動 前: ${s.players.map((p) => esc(p) + sg(c.before.delta[p])).join(" ")}<br>点数移動 後: ${s.players.map((p) => esc(p) + sg(c.after.delta[p])).join(" ")}<br>
      局終了時 前: ${s.players.map((p) => esc(p) + " " + fmt(c.before.end_points[p])).join(" ")}<br>局終了時 後: ${s.players.map((p) => esc(p) + " " + fmt(c.after.end_points[p])).join(" ")}<br>
      供託 ${fmt(c.before.kyotaku_after)} → ${fmt(c.after.kyotaku_after)}</span></div>`).join("") : "<div>変わる局はありません</div>"}</div>
    ${pv.warnings.map((w) => `<div class="advice">${esc(w)}</div>`).join("")}
    ${pv.checks.length ? `<div class="sub">点数確認の結果が変わるもの: ${pv.checks.map((c) => `${esc(c.label)}(${c.before_ok ? "一致" : "不一致"}→${c.after_ok ? "一致" : "不一致"})`).join("、")}</div>` : ""}
    <div class="row sticky" style="margin-top:10px"><button data-act="amend-cancel">戻る(保存しない)</button><button class="primary" data-act="amend-do">確定する</button></div>`;
}
function deleteSheet() {
  const g = home.find((x) => x.id === sheet.id) || {players: [], label: ""};
  return `<h1>対局を削除</h1>${sErr()}<p class="sub">次の対局をこの端末から削除します。</p>
    <div class="list"><div><b>${esc(g.league_label || "")}${g.format_label ? "・" + esc(g.format_label) : ""}</b> ${g.finished ? "(終了)" : esc(g.label || "")}${g.section ? ` 第${g.section}節` : ""}</div>
      <div>${esc(g.date || "")}<br>${esc(g.players.join(" / "))}</div></div>
    <div class="advice"><b>削除すると元に戻せません。</b>この対局の記録(操作履歴)がこの端末から消え、取り消しも復元もできません(事前に「バックアップ」でコピーしてあれば、そこから復元できます)。他の対局・名前の設定には影響しません。</div>
    <div class="row sticky"><button data-act="close">キャンセル</button><button class="danger" data-act="do-delete" data-v="${esc(sheet.id)}" style="font-weight:700">削除する</button></div>`;
}
function backupSheet() {
  return `<h1>バックアップ</h1>${sErr()}<p class="sub">全対局の操作履歴をまとめてコピーします。端末のデータが消えたときは、貼り付けて復元できます(同じIDの対局は上書きしません)。</p>
    <button class="primary" data-act="copy-all" style="width:100%">全対局をコピー</button>
    <h2>復元(貼り付け)</h2><textarea class="memo" data-restore placeholder="コピーしたバックアップをここに貼り付け"></textarea>
    <button data-act="restore" style="width:100%;margin-top:8px">貼り付けた内容を復元</button><div class="row sticky" style="margin-top:10px"><button data-act="close">閉じる</button></div>`;
}

// ---------------------------------------------------------------- 操作
function refreshPreview() {
  sheet.pv = null; sheet.pvErr = "";
  const ws = activeWs(); if (ws.length > 1) ws[1].deal_in = ws[0].deal_in;      // 放銃者は2人共通
  ws.forEach((w) => {
    syncAuto(w);
    // 修正: 門前⇔副露が変わったら、手動の符は持ち越さない(符が変わりうるため選び直してもらう)
    if (sheet.edit && w.fu_manual && w.win_form && (w.win_form === "open") !== w.fuOpen) {
      Object.assign(w, {fu: null, fu_detail: null, fu_manual: false});
      sheet.edit.notes = sheet.edit.notes.filter((n) => n !== fuNote(w)).concat([fuNote(w)]);
      syncAuto(w);
    }
  });
  const ready = ws.every((w) => w.winner && (w.win_type === "tsumo" || w.deal_in) && w.win_form && (w.yakuman || (w.han && (w.han >= 5 || w.fu))));
  if (!ready) return;
  try { sheet.pv = E.previewWin(wState(), wEvent()); } catch (e) { if (!(e instanceof E.GameError)) throw e; sheet.pvErr = e.message; }
}
// 和了者1人分の内容(和了者・放銃者・ロン/ツモは含めない)。満貫以上は符を持たない(古い入力値・内訳も残さない)
const winBody = (w) => { const noFu = w.yakuman || (w.han && w.han >= 5);
  return {win_form: w.win_form, yaku: w.yaku, han: w.yakuman ? null : w.han, fu: noFu ? null : w.fu, yakuman: w.yakuman, dora: w.dora, fu_detail: noFu || w.fu === null ? null : w.fu_detail}; };
// ダブロンのチェックが入っているときだけ、2人目を extra_wins として送る(チェックを外した2人目の入力は送らない)
const wEvent = () => { const w = sheet.w, ev = Object.assign({type: "win", win_type: w.win_type, winner: w.winner, deal_in: w.win_type === "ron" ? w.deal_in : null}, winBody(w));
  if (sheet.dbl && sheet.w2) ev.extra_wins = [Object.assign({winner: sheet.w2.winner}, winBody(sheet.w2))];
  return ev; };
// 過去局の和了内容の差し替え(和了者・放銃者・ロン/ツモは含めない。ダブロンの局は2人目の内容も extra で送る)。入力画面の値の写しを持つ
const editEvent = () => { const ws = activeWs(), ev = {type: "amend", seq: sheet.edit.seq, op: "win_edit", win: winBody(ws[0])};
  if (ws.length > 1) ev.extra = [winBody(ws[1])];
  return JSON.parse(JSON.stringify(ev)); };
// 現在の記録を入力値にして修正画面を開く。翻・符が自動計算と同じなら自動のまま(ドラの追加などに追従)、違えば手動として保つ(ダブロンは2人とも)
function openWinEdit(seq) {
  const c = E.winEditContext(doc.events, seq), wins = [c.win].concat(c.extra || []);
  const ws = wins.map((x) => {
    const o = JSON.parse(JSON.stringify(x)), w = Object.assign(o, {yaku: o.yaku.filter((n) => n !== "立直"), han_manual: false, fu_manual: false});
    const ah = E.autoHan(c.state, w), af = E.autoFu(w);
    w.han_manual = !((ah.status === "ok" && !w.yakuman && ah.han === w.han) || (ah.status === "yakuman" && w.yakuman === 1));
    w.fu_manual = w.fu !== null && !(af && af.fu === w.fu && w.fu_detail?.input?.auto === af.auto);     // 内訳ごと保つ(開いただけでは変えない)
    w.fuOpen = w.win_form === "open";
    return w;
  });
  sheet = {kind: "win", w: ws[0], w2: ws[1] || null, dbl: ws.length > 1, k: 0, edit: {seq, base: c.state, rs: ws.map((w) => c.state.riichi.includes(w.winner)), notes: []}};
  refreshPreview();
}
const fuNote = (w) => `${w.winner}: 門前/副露が変わったため、符を選び直してください`;
const markFu = (w) => { if (sheet.edit) { w.fuOpen = w.win_form === "open"; sheet.edit.notes = sheet.edit.notes.filter((n) => n !== fuNote(w)); } };     // 手動の符を選んだときの門前/副露
const blankFc = () => ({chiitoi: false, wait: "ryanmen", pair: "none", melds: [0, 1, 2, 3].map(() => ({kind: "seq", open: false, yao: false, completed: false}))});
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

async function copyText(text, okMsg) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); toast(okMsg); return; } } catch (e) {}
  const ta = document.querySelector("textarea[data-sel]") || Object.assign(document.createElement("textarea"), {value: text});
  if (!ta.parentNode) { ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); }
  ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false; try { ok = document.execCommand("copy"); } catch (e) {}
  if (ta.style.opacity === "0") ta.remove();
  toast(ok ? okMsg : "コピーできませんでした。表示された文字を長押しして選択してください", ok ? 2200 : 5000);
}
const backupDoc = (d) => ({format: "c01-mobile-backup", version: 1, games: d});

const H = {
  "to-settings": () => { err = ""; setFrom = "home"; screen = "settings"; setForm = {names: (family() || ["", "", "", ""]).slice()}; },
  "save-settings": () => {
    const names = setForm.names.map((x) => x.trim());
    if (!names.every((n) => NAME_RE.test(n))) { err = "4人とも、6文字以内で、数字・空白・区切り文字を含まない名前を入力してください"; return; }
    if (new Set(names).size !== 4) { err = "同じ名前は使えません"; return; }
    const g = guests().filter((x) => !names.includes(x));
    if (!LS.set(FAMILY_KEY, JSON.stringify(names))) { err = "端末への保存に失敗しました"; return; }
    if (g.length !== guests().length) LS.set(GUESTS_KEY, JSON.stringify(g));
    err = ""; toast("保存しました");
    if (setFrom === "start") { screen = "start"; startForm = {league: "regular", format: "hanchan", players: [], date: todayStr(), section: null, op: rid()}; } else { screen = "home"; home = Store.list(); }
  },
  "to-start": () => { err = ""; if (!family()) { setFrom = "start"; screen = "settings"; setForm = {names: ["", "", "", ""]}; return; } screen = "start"; startForm = {league: "regular", format: "hanchan", players: [], date: todayStr(), section: null, op: rid()}; },
  "to-home": () => { screen = "home"; err = ""; home = Store.list(); },
  league: (v) => { startForm.league = v; startForm.players = []; },
  format: (v) => { startForm.format = v; },
  pick: (v) => { const a = startForm.players, i = a.indexOf(v); if (i >= 0) a.splice(i, 1); else if (a.length < 4) a.push(v); },
  "add-guest": () => {
    const el = document.querySelector("[data-in=guest]"), n = (el.value || "").trim();
    if (!NAME_RE.test(n) || (family() || []).includes(n)) { err = "参加者名は6文字以内で、数字・空白・区切り文字を含まない、通常戦の4人以外の名前にしてください"; return; }
    const g = guests(); if (!g.includes(n)) { g.push(n); LS.set(GUESTS_KEY, JSON.stringify(g)); }
    err = "";
  },
  create: () => { try { newGame(startForm); screen = "game"; err = ""; } catch (e) { if (!(e instanceof E.GameError)) throw e; err = e.message; } },
  open: (v) => { const d = Store.load(v); if (!d) { err = "対局を読み込めません"; return; } try { setDoc(d); screen = "game"; err = ""; } catch (e) { err = "この対局の記録を読み込めません: " + e.message; } },
  riichi: (v) => {                // 立直済みの人をもう一度タップすると解除(棒を戻す)。それ以外は立直
    if (state.riichi.includes(v)) { if (commit({type: "riichi_cancel", player: v})) toast(`${v}の立直を解除しました(1,000点を戻しました)`); }
    else commit({type: "riichi", player: v});
  },
  undo: () => { undo(); },
  "to-format": (v) => { if (commit({type: "format", format: v})) toast(`${E.FORMATS[v]}に変更しました(間違えたら「取り消し」で戻せます)`); },
  "save-leave": () => {           // 保存は操作のたびに済んでいる。ここでは書き直して読み戻し、確認できたときだけ一覧へ戻る(終了にはしない)
    if (!persist()) { toast("保存に失敗しました。一覧へは戻りません。「メモ」→「この対局の記録(復元用)をコピー」で退避してください", 6000); return; }
    const d = Store.load(doc.id);
    if (!d || d.rev !== doc.rev || JSON.stringify(d.events) !== JSON.stringify(doc.events)) { saveFailed = true; banner(); toast("保存した内容を確認できませんでした。一覧へは戻りません", 6000); return; }
    LS.del("c01pwa:v1:last"); screen = "home"; err = ""; home = Store.list();      // 次回起動は一覧から(自動で開き直さない)
    toast("一時保存しました。一覧の「進行中」から続きを再開できます");
  },
  "ask-delete": (v) => { sheet = {kind: "del", id: v}; },
  "do-delete": (v) => {           // この対局の保存データだけを消す(他の対局・名前設定・バックアップ用の保存は触らない)。消えたことを読み戻して確認する
    const key = PREFIX + v;
    if (LS.get(key) !== null) { LS.del(key); if (LS.get(key) !== null) { sheet.err = "削除できませんでした(端末の保存領域を変更できません)。この対局は残っています"; return; } }
    if (LS.get("c01pwa:v1:last") === v) LS.del("c01pwa:v1:last");
    if (doc && doc.id === v) { doc = null; state = null; }
    sheet = null; home = Store.list(); toast("対局を削除しました(元に戻せません)");
  },
  close: () => { sheet = null; },
  "sheet-hist": () => { sheet = {kind: "hist"}; },
  "hist-open": (v) => { sheet = {kind: "histd", seq: Number(v)}; },
  "hist-back": () => { sheet = {kind: "hist"}; },
  "amend-ask": (v) => {            // 修正の確認画面を作る(保存しない。修正後の全件再生・局進行の検査はここで行う)
    const [op, i] = v.split(":"), seq = sheet.seq, player = state.players[Number(i)];
    const ev = {type: "amend", seq, op, player};
    try { sheet = {kind: "amend", ev, pv: E.amendPreview(doc.events, ev), seq}; }
    catch (e) { if (!(e instanceof E.GameError)) throw e; sheet.err = e.message; }
  },
  "amend-cancel": () => { sheet = sheet.back || {kind: "histd", seq: sheet.seq}; },
  "wedit-open": () => { try { openWinEdit(sheet.seq); } catch (e) { if (!(e instanceof E.GameError)) throw e; sheet.err = e.message; } },
  "wedit-back": () => { sheet = {kind: "histd", seq: sheet.edit.seq}; },
  "w-riichi": (v) => {             // 和了者本人の立直(ダブロンは押した側の和了者)。立直の役・裏ドラ・翻数がずれないよう、翻数は自動計算に戻す
    const on = v === "1", i = sheet.k === 1 ? 1 : 0, w = activeWs()[i]; if (on === sheet.edit.rs[i]) return;
    sheet.edit.rs[i] = on; w.han_manual = false;
    sheet.edit.notes = [`${activeWs().length > 1 ? w.winner + ": " : ""}${on ? "立直を追加します。立直の役を自動で加え、翻数を自動計算に戻しました" : "立直を解除します。立直・一発などの役と裏ドラを外し、翻数を自動計算に戻しました。和了形態を選んでください"}`];
    refreshPreview();
  },
  "wedit-check": () => {           // 修正の確認画面へ(保存しない)。戻ると入力中の内容のまま
    const ev = editEvent();
    try { sheet = {kind: "amend", ev, pv: E.amendPreview(doc.events, ev), seq: ev.seq, back: sheet}; }
    catch (e) { if (!(e instanceof E.GameError)) throw e; sheet.err = e.message; }
  },
  "amend-do": () => {              // 確定。保存前にもう一度検証し、保存に失敗したら元のデータのまま
    const ev = sheet.ev, seq = sheet.seq;
    try { E.amendPreview(doc.events, ev); } catch (e) { if (!(e instanceof E.GameError)) throw e; sheet.err = e.message; return; }
    const keep = sheet;
    if (commit(ev)) { sheet = {kind: "histd", seq}; toast(`${seq}局目の${ev.op === "win_edit" ? "和了内容" : "立直"}を修正しました(間違えたら「取り消し」で戻せます)`); }
    else { sheet = keep; if (!sheet.err) sheet.err = "保存に失敗したため修正していません。元の記録のままです"; }
  },
  "sheet-win": (v) => { sheet = {kind: "win", w: blankW(v), w2: null, dbl: false, k: 0}; refreshPreview(); },
  "w-dbl": () => {                 // ダブロンのチェック。外しても2人目の入力は保持する(もう一度入れると戻る)が、登録には含めない
    if (sheet.edit) return;        // 過去局の修正では、ダブロンかどうかは変えられない
    sheet.dbl = !sheet.dbl;
    if (sheet.dbl && !sheet.w2) sheet.w2 = blankW("ron");
    if (sheet.w2) { sheet.w2.deal_in = sheet.w.deal_in; if (sheet.w2.winner && (sheet.w2.winner === sheet.w.winner || sheet.w2.winner === sheet.w.deal_in)) sheet.w2.winner = null; }
    refreshPreview();
  },
  "w-winner": (v) => {
    if (sheet.k === 1) { const w = sheet.w2; if (v === sheet.w.winner || v === sheet.w.deal_in) return; w.winner = v; }
    else {
      const w = sheet.w; w.winner = v; if (w.deal_in === v) w.deal_in = null;
      if (sheet.w2 && sheet.w2.winner === v) sheet.w2.winner = null;
    }
    refreshPreview();
  },
  "w-dealin": (v) => { sheet.w.deal_in = v; if (sheet.w2 && sheet.w2.winner === v) sheet.w2.winner = null; refreshPreview(); },
  "w-form": (v) => { cw().win_form = v; refreshPreview(); },
  "w-yaku": (v) => { const a = cw().yaku, i = a.indexOf(v); if (i >= 0) a.splice(i, 1); else a.push(v); refreshPreview(); },
  "w-more": () => { const w = cw(); w.moreYaku = !w.moreYaku; },
  "w-dora": (v) => { const w = cw(), [k, d] = v.split(":"); w.dora[k] = Math.max(0, Math.min(k === "aka" ? 3 : 20, w.dora[k] + Number(d))); refreshPreview(); },
  "w-han": (v) => { Object.assign(cw(), {han: Number(v), yakuman: 0, han_manual: true}); refreshPreview(); },
  "w-han-auto": () => { cw().han_manual = false; refreshPreview(); },
  "w-yakuman": () => { Object.assign(cw(), {yakuman: 1, han: null, han_manual: true}); refreshPreview(); },
  "w-fu": (v) => { const w = cw(); Object.assign(w, {fu: Number(v), fu_detail: null, fu_manual: true}); markFu(w); refreshPreview(); },
  "w-fu-auto": () => { cw().fu_manual = false; refreshPreview(); },
  "fu-more": () => { const w = cw(); w.fuMore = !w.fuMore; },
  "w-submit": () => { commit(wEvent()); },
  "fu-open": () => { sheet = Object.assign({}, sheet, {kind: "fu", fc: blankFc(), fcRes: null, err: ""}); },
  "fu-back": () => { sheet.kind = "win"; sheet.err = ""; },
  "fu-calc": () => { const f = sheet.fc, w = cw();
    try { sheet.fcRes = E.calcFu({win: w.win_type, closed: w.win_form !== "open", chiitoi: f.chiitoi, wait: f.wait, pair: f.pair, melds: f.melds.map((m) => ({kind: m.kind, open: m.open, yao: m.kind === "seq" ? false : m.yao, completed: m.completed}))}); sheet.err = ""; }
    catch (e) { if (!(e instanceof E.GameError)) throw e; sheet.fcRes = null; sheet.err = e.message; } },
  "fu-use": () => { const r = sheet.fcRes, w = cw(); Object.assign(w, {fu: r.fu, fu_detail: {items: r.items, raw: r.raw, input: sheet.fc}, fu_manual: true}); sheet.kind = "win"; markFu(w); refreshPreview(); },
  "sheet-draw": () => { sheet = {kind: "draw", d: {}}; },
  "d-t": (v) => { const [p, t] = v.split(/:(?=[01]$)/); sheet.d[p] = t === "1"; },
  "d-all": (v) => { state.players.forEach((p) => { sheet.d[p] = v === "1"; }); },
  "d-submit": () => { commit({type: "draw", kind: "exhaustive", tenpai: Object.fromEntries(state.players.map((p) => [p, sheet.d[p]]))}); },
  "d-nine": () => { commit({type: "draw", kind: "nine_terminals"}); },
  "sheet-check": () => { sheet = {kind: "check", o: {}}; },
  "c-ok": () => { commit({type: "check", observed: null}); },
  "c-submit": () => { const o = readObs(); if (o) commit({type: "check", observed: o}); },
  "sheet-finish": () => { sheet = {kind: "finish", o: {}}; },
  "f-same": () => { commit({type: "finish", observed: Object.assign({}, state.points)}); },
  "f-submit": () => { const o = readObs(); if (o) commit({type: "finish", observed: o}); },
  "sheet-memo": () => { sheet = {kind: "memo"}; },
  "copy-memo": () => copyText(E.generateMemo(state), "メモをコピーしました。iPhoneのメモに貼り付けてください"),
  "copy-ext": () => copyText(JSON.stringify(E.extData(state, {id: doc.id, start_op: doc.start_op}), null, 1), "拡張データをコピーしました"),
  "copy-backup": () => copyText(JSON.stringify(backupDoc([doc])), "この対局の記録をコピーしました"),
  "sheet-backup": () => { sheet = {kind: "backup"}; },
  "copy-all": () => copyText(JSON.stringify(backupDoc(Store.list().map((g) => Store.load(g.id)).filter(Boolean))), "全対局をコピーしました"),
  restore: () => {
    const t = (document.querySelector("[data-restore]") || {}).value || ""; let n = 0;
    try {
      const b = JSON.parse(t); if (b.format !== "c01-mobile-backup" || !Array.isArray(b.games)) throw new Error("形式が違います");
      for (const d of b.games) {
        if (!d || typeof d.id !== "string" || !/^[0-9a-f]{12}$/.test(d.id) || !Array.isArray(d.events)) continue;
        E.replay(d.events);                        // 壊れた記録は取り込まない
        if (Store.load(d.id)) continue;            // 既存の対局は上書きしない
        if (d.start_op && Store.list().some((g) => g.start_op === d.start_op)) continue;   // 同じ開始操作の対局を二重に作らない
        d.undo_log = Array.isArray(d.undo_log) ? d.undo_log : []; d.rev = Number.isInteger(d.rev) ? d.rev : 1;
        if (!Store.save(d)) throw new Error("保存に失敗しました"); n++;
      }
      sheet = null; home = Store.list(); toast(`${n}件を復元しました`);
    } catch (e) { sheet.err = "復元できません: " + e.message; }
  },
  noop: () => {},
};
function readObs() {
  const o = {}; for (const p of state.players) { const v = sheet.o[p]; if (v === undefined || v === "") { sheet.err = "4人分の実際の点数を入力してください"; return null; } o[p] = Number(v); }
  return o;
}

document.addEventListener("click", (e) => {
  if (e.target.id === "sheet-bg") { sheet = null; render(); return; }
  const el = e.target.closest("[data-act]"); if (!el || el.disabled) return;
  e.preventDefault();
  const fn = H[el.dataset.act]; if (!fn) return;
  if (sheet) { sheet.err = ""; if (el.dataset.k !== undefined) sheet.k = Number(el.dataset.k); }      // 和了入力の対象(1人目/2人目)
  const r = fn(el.dataset.v);
  if (r && r.then) r.then(render); else render();
});
document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.dataset.set !== undefined && setForm) setForm.names[Number(t.dataset.set)] = t.value;
  else if (t.dataset.obs && sheet) sheet.o[t.dataset.obs] = t.value;
  else if (t.dataset.in === "date") startForm.date = t.value;
  else if (t.dataset.in === "section") { startForm.section = t.value ? Number(t.value) : null; const b = document.querySelector("[data-act=create]"); if (b) b.disabled = !(startForm.players.length === 4 && startForm.section); }
});
document.addEventListener("change", (e) => {
  const k = e.target.dataset.fc; if (!k || !sheet) return;
  const f = sheet.fc, val = e.target.type === "checkbox" ? e.target.checked : e.target.value;
  if (k === "chiitoi") f.chiitoi = val; else if (k === "wait" || k === "pair") f[k] = val;
  else { const [m, field] = k.split("."); const i = Number(m.slice(1)); f.melds[i][field] = field === "kind" ? val : (field === "completed" ? val : val === "true"); }
  sheet.fcRes = null; render();
});

// ---------------------------------------------------------------- 起動
(async function init() {
  if ("serviceWorker" in navigator && window.isSecureContext) {
    try { await navigator.serviceWorker.register("sw.js"); swStatus = "有効(通信なしで起動できます)"; } catch (e) { swStatus = "登録に失敗しました"; }
  } else swStatus = "無効(HTTPSまたはlocalhostで開いたときだけ使えます)";
  try { if (navigator.storage && navigator.storage.persist) persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist()); } catch (e) {}
  if (!LS.set("c01pwa:v1:probe", "1")) { saveFailed = true; }
  LS.del("c01pwa:v1:probe");
  const last = LS.get("c01pwa:v1:last"), d = last && Store.load(last);
  if (d) { try { setDoc(d); screen = "game"; } catch (e) { err = "前回の対局を読み込めません: " + e.message; } }
  if (screen === "home") home = Store.list();
  render();
})();
