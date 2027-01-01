(() => {
  const SITES = ["Abdomen L","Abdomen R","Thigh L","Thigh R","Arm L","Arm R"];
  const KG_LB = 2.20462;
  const makeDefault = () => ({
    settings:{ startDate:todayStr(), unit:"kg", startWeightKg:null, goalWeightKg:null, heightCm:null, weeksPerStep:4, steps:[2.5,5,7.5,10] },
    doses:[], weights:[]
  });

  // ---------- dates ----------
  const pad = n => String(n).padStart(2,"0");
  const todayStr = () => { const t = new Date(); return `${t.getFullYear()}-${pad(t.getMonth()+1)}-${pad(t.getDate())}`; };
  const parse = s => { const [y,m,d] = s.split("-").map(Number); return Date.UTC(y,m-1,d); };
  const fmt = ms => new Date(ms).toISOString().slice(0,10);
  const addDays = (s,n) => fmt(parse(s) + n*864e5);
  const diff = (a,b) => Math.round((parse(b) - parse(a)) / 864e5); // b - a in days
  const nice = (s, opt={month:"short", day:"numeric"}) => new Date(parse(s)).toLocaleDateString(undefined, {...opt, timeZone:"UTC"});
  const niceW = s => nice(s, {weekday:"short", month:"short", day:"numeric"});
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const uid = () => Math.random().toString(36).slice(2,10) + Date.now().toString(36);

  // ---------- units ----------
  const U = () => state.settings.unit;
  const toDisp = kg => kg == null ? null : (U() === "lb" ? kg * KG_LB : kg);
  const fromDisp = v => U() === "lb" ? v / KG_LB : v;
  const w1 = kg => kg == null ? "—" : toDisp(kg).toFixed(1);

  // ---------- plan ----------
  const S = () => state.settings;
  const stepLen = () => Math.max(1, S().weeksPerStep | 0) ;
  const mgForWeek = w => S().steps[Math.min(Math.floor(w / stepLen()), S().steps.length - 1)];
  const phaseOfWeek = w => Math.min(Math.floor(w / stepLen()), S().steps.length - 1);
  const weekDate = w => addDays(S().startDate, w*7);
  const currentWeek = () => Math.floor(diff(S().startDate, todayStr()) / 7);
  const planWeeks = () => S().steps.length * stepLen();

  function weekStatus(w){
    const dose = state.doses.find(d => d.week === w);
    if (dose) return {k:"done", dose};
    const d = diff(todayStr(), weekDate(w)); // days until
    if (d < -3) return {k:"missed"};
    if (d <= 0) return {k:"due", overdue:-d};
    return {k:"up", inDays:d};
  }
  function nextDose(){
    const total = Math.max(planWeeks(), currentWeek() + 2);
    for (let w = 0; w < total + 4; w++){
      const st = weekStatus(w);
      if (st.k === "due" || st.k === "up") return {w, ...st};
    }
    return null;
  }
  const sortedWeights = () => [...state.weights].sort((a,b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const startWeight = () => S().startWeightKg ?? (sortedWeights()[0]?.kg ?? null);
  const latestWeight = () => { const s = sortedWeights(); return s.length ? s[s.length-1] : null; };

  // ---------- persistence ----------
  // One row per person in the "trackers" table. "rev" goes up by one on every save, so a
  // device holding old data can never overwrite newer entries made on another device.
  let state = makeDefault();
  let sb = null, userId = null, rev = null, ready = false;
  let writing = false, dirty = false, lastSave = null;

  function setStatus(kind, text){
    const el = $("status");
    el.className = "status " + kind; el.querySelector("span").textContent = text;
  }
  const isDate = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parse(s)) && fmt(parse(s)) === s;
  const posNum = v => typeof v === "number" && isFinite(v) && v > 0 ? v : null;
  const text = (v, n) => typeof v === "string" ? v.slice(0, n) : "";
  const list = v => Array.isArray(v) ? v.filter(x => x && typeof x === "object") : [];
  function normalize(d){
    const out = makeDefault(), s = (d && d.settings) || {}, o = out.settings;
    if (isDate(s.startDate)) o.startDate = s.startDate;
    if (s.unit === "lb") o.unit = "lb";
    for (const k of ["startWeightKg","goalWeightKg","heightCm"]) o[k] = posNum(s[k]);
    if (posNum(s.weeksPerStep)) o.weeksPerStep = Math.max(1, Math.min(12, Math.round(s.weeksPerStep)));
    if (Array.isArray(s.steps) && s.steps.length && s.steps.length <= 12 && s.steps.every(posNum)) o.steps = s.steps;
    out.doses = list(d && d.doses).filter(x => isDate(x.date) && posNum(x.mg)).map(x => ({
      id: text(x.id, 40) || uid(), week: Number.isInteger(x.week) && x.week >= 0 ? x.week : null,
      date: x.date, mg: x.mg, site: SITES.includes(x.site) ? x.site : null, note: text(x.note, 160) }));
    out.weights = list(d && d.weights).filter(x => isDate(x.date) && posNum(x.kg)).map(x => ({
      id: text(x.id, 40) || uid(), date: x.date, kg: x.kg, note: text(x.note, 120) }));
    return out;
  }

  async function fetchRow(){
    const { data, error } = await sb.from("trackers").select("data,rev").eq("user_id", userId).maybeSingle();
    if (error) throw error;
    return data;
  }
  async function writeRow(){
    const body = { ...structuredClone(state), saveId: uid() };
    lastSave = body.saveId;
    if (rev === null){
      const { error } = await sb.from("trackers").insert({ user_id: userId, data: body, rev: 1 });
      if (!error){ rev = 1; return true; }
      if (error.code !== "23505") throw error; // 23505: the row already exists
      return false;
    }
    const { data, error } = await sb.from("trackers").update({ data: body, rev: rev + 1 })
      .eq("user_id", userId).eq("rev", rev).select("rev");
    if (error) throw error;
    if (!data.length) return false;
    rev = data[0].rev; return true;
  }
  async function save(){
    if (!ready) return;
    dirty = true;
    if (writing) return;
    writing = true;
    const who = userId;
    let conflict = false;
    setStatus("busy", "Saving…");
    try {
      while (dirty && userId === who){
        const attempted = lastSave;
        dirty = false;
        if (await writeRow()) continue;
        const row = await fetchRow();
        if (userId !== who) return;
        rev = row ? row.rev : null;
        // This save went through but its reply was lost.
        if (row && row.data.saveId === lastSave) continue;
        // An earlier save went through but its reply was lost: carry on from it.
        if (!row || (attempted && row.data.saveId === attempted)){ dirty = true; continue; }
        state = normalize(row.data); dirty = false; conflict = true; render();
      }
      if (userId !== who) return;
      if (conflict) setStatus("err", "Updated on another device. Please add your last change again");
      else setStatus("ok", "Saved");
    } catch (e){
      if (userId !== who) return;
      dirty = true;
      setStatus("err", "Not saved yet. Check your connection");
      setTimeout(() => { if (dirty && !writing && userId === who) save(); }, 8000);
    } finally { writing = false; if (dirty && userId && userId !== who) save(); }
  }
  // Pick up changes from other devices when coming back to the page.
  async function refresh(){
    if (!ready || writing) return;
    if (dirty) return save();
    const who = userId;
    try {
      const row = await fetchRow();
      if (userId !== who || writing || dirty || !row || row.rev === rev) return;
      rev = row.rev; state = normalize(row.data); render(); setStatus("ok", "Saved");
    } catch { /* still showing the last loaded data; saving reports problems */ }
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  addEventListener("online", refresh);
  addEventListener("beforeunload", e => { if (dirty || writing) e.preventDefault(); });

  // ---------- render ----------
  function render(){
    renderStrip(); renderTiles(); renderSchedule(); renderWeights(); fillSettings();
  }

  function renderStrip(){
    const steps = S().steps, L = stepLen(), cw = currentWeek(), total = planWeeks();
    const el = document.getElementById("scale");
    el.style.gridTemplateColumns = `repeat(${steps.length},minmax(0,1fr))`;
    const todayTick = cw < 0 ? -1 : Math.min(cw, total - 1);
    let logged = 0;
    el.innerHTML = steps.map((mg,i) => {
      let t = "";
      for (let w = i*L; w < (i+1)*L; w++){
        const k = weekStatus(w).k; if (k === "done") logged++;
        t += `<span class="${k === "done" ? "logged" : k}" title="Week ${w+1}, ${esc(nice(weekDate(w)))}">${w === todayTick ? "<em>Today</em>" : ""}<i style="height:${20 + Math.round(24 * i / Math.max(1, steps.length-1))}px"></i></span>`;
      }
      const last = i === steps.length-1;
      return `<div class="step c${Math.min(i,3)}"><div class="ticks">${t}</div><div class="base"></div><b>${mg} mg</b><small>${last ? "From " : ""}${esc(nice(weekDate(i*L)))}${last ? "" : `<span> – ${esc(nice(weekDate((i+1)*L - 1)))}</span>`}</small></div>`;
    }).join("");
    const days = diff(S().startDate, todayStr());
    const note = days < 0 ? `Starts ${nice(S().startDate)}` : days >= total*7 ? `Maintenance at ${steps[steps.length-1]} mg` : `Week ${cw+1} of ${total}, ${logged} logged`;
    document.getElementById("planNote").textContent = note;
    document.getElementById("subtitle").textContent = `Started ${niceW(S().startDate)}, injection day ${new Date(parse(S().startDate)).toLocaleDateString(undefined,{weekday:"long",timeZone:"UTC"})}`;
  }

  const TILE_ICONS = {
    scale: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M7 10a7 7 0 0 1 10 0l-2.5 2.5h-5z"/><path d="m12 12.5 1-3"/>',
    down: '<path d="m3 7 6 6 4-4 8 8"/><path d="M15 17h6v-6"/>',
    syringe: '<path d="m18 2 4 4"/><path d="m17 7 3-3"/><path d="M19 9 8.7 19.3a2.4 2.4 0 0 1-3.4 0l-.6-.6a2.4 2.4 0 0 1 0-3.4L15 5z"/><path d="m9 11 4 4"/><path d="m5 19-3 3"/><path d="m14 4 6 6"/>',
    calendar: '<rect x="3" y="4" width="18" height="17" rx="3"/><path d="M8 2v4M16 2v4M3 10h18"/>'
  };
  const tileIcon = n => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TILE_ICONS[n]}</svg>`;
  function renderTiles(){
    const cur = latestWeight(), sw = startWeight(), u = U();
    const lost = cur && sw != null ? sw - cur.kg : null;
    const pct = lost != null && sw ? (lost / sw * 100) : null;
    const cw = Math.max(0, currentWeek());
    const nd = nextDose();
    let ndBig = "—", ndSub = "Plan complete";
    if (nd){
      ndBig = nice(weekDate(nd.w));
      ndSub = `${mgForWeek(nd.w)} mg · ` + (nd.k === "due" ? (nd.overdue ? `${nd.overdue} day${nd.overdue>1?"s":""} overdue` : "due today") : `in ${nd.inDays} day${nd.inDays>1?"s":""}`);
    }
    const bmi = cur && S().heightCm ? cur.kg / Math.pow(S().heightCm/100, 2) : null;
    const tiles = [
      {i:"scale", l:"Current weight", big: cur ? `${w1(cur.kg)}<small>${u}</small>` : "—", sub: cur ? `Weighed ${nice(cur.date)}${bmi ? ` · BMI ${bmi.toFixed(1)}` : ""}` : "Add your first weigh-in below"},
      {i:"down", l:"Lost so far", big: lost != null ? `${lost >= 0 ? "" : "+"}${Math.abs(toDisp(lost)).toFixed(1)}<small>${u}</small>` : "—", sub: pct != null ? `${pct.toFixed(1)}% of starting weight` : "Needs a starting weight"},
      {i:"syringe", l:"This week's dose", big: `${mgForWeek(cw)}<small>mg</small>`, sub: currentWeek() < 0 ? "Plan hasn't started" : `Week ${cw+1} · step ${phaseOfWeek(cw)+1} of ${S().steps.length}`},
      {i:"calendar", l:"Next injection", big: ndBig, date: true, sub: ndSub, hl: nd && nd.k === "due"}
    ];
    document.getElementById("tiles").innerHTML = tiles.map(t => `<div class="tile${t.hl ? " hl" : ""}"><span class="label">${tileIcon(t.i)}${t.l}</span><span class="big${t.date ? " date" : ""}">${t.big}</span><span class="sub">${esc(t.sub)}</span></div>`).join("");
  }

  function renderSchedule(){
    const L = stepLen(), steps = S().steps, cw = currentWeek();
    const total = Math.max(planWeeks(), cw + 2);
    const nd = nextDose();
    let html = "";
    for (let p = 0; p < steps.length; p++){
      const from = p*L, to = p === steps.length-1 ? total : (p+1)*L;
      if (from >= to) continue;
      html += `<div class="phase c${Math.min(p,3)}"><div class="phase-head"><strong>${steps[p]} mg</strong><span class="meta-text">Weeks ${from+1}–${to}${p === steps.length-1 ? ", continuing" : ""}</span></div><div class="group">`;
      for (let w = from; w < to; w++){
        const st = weekStatus(w), date = weekDate(w);
        let detail = "", act = "";
        if (st.k === "done"){
          const bits = [];
          if (st.dose.date !== date) bits.push(`Taken ${nice(st.dose.date)}`);
          if (+st.dose.mg !== +mgForWeek(w)) bits.push(`${st.dose.mg} mg`);
          if (st.dose.site) bits.push(st.dose.site);
          if (st.dose.note) bits.push(st.dose.note);
          detail = `<span class="sr">Logged. </span>` + (bits.map(esc).join(" · ") || "Logged");
          act = `<button class="ghost" data-del-dose="${esc(st.dose.id)}" aria-label="Remove dose for week ${w+1}">Remove</button>`;
        } else if (st.k === "missed"){
          detail = "Not logged";
          act = `<button data-log="${w}">Log</button>`;
        } else if (st.k === "due"){
          detail = st.overdue ? `${st.overdue} day${st.overdue>1?"s":""} overdue` : "Due today";
          act = `<button class="primary" data-log="${w}">Log dose</button>`;
        } else {
          if (st.inDays <= 7) detail = `In ${st.inDays} day${st.inDays>1?"s":""}`;
          if (nd && nd.w === w) act = `<button data-log="${w}">Log early</button>`;
        }
        html += `<div class="week ${st.k === "done" ? "logged" : st.k}"${w === cw ? ` aria-current="date"` : ""}><i></i><span class="wk">Wk ${w+1}</span><div class="when"><b>${esc(niceW(date))}</b>${detail ? `<div>${detail}</div>` : ""}</div><div>${act}</div></div>`;
      }
      html += `</div></div>`;
    }
    const extra = state.doses.filter(d => d.week == null || d.week >= total);
    if (extra.length){
      html += `<div class="phase"><div class="phase-head"><strong>Other doses</strong></div><div class="group">` + extra.map(d => `<div class="week logged c1"><i></i><span class="wk">Extra</span><div class="when"><b>${esc(niceW(d.date))}</b><div>${esc([d.mg + " mg", d.site, d.note].filter(Boolean).join(" · "))}</div></div><div><button class="ghost" data-del-dose="${esc(d.id)}">Remove</button></div></div>`).join("") + `</div></div>`;
    }
    document.getElementById("schedule").innerHTML = html;
  }

  function renderWeights(){
    const u = U();
    document.getElementById("wValLabel").textContent = `Weight (${u})`;
    const list = sortedWeights();
    const sw = startWeight(), goal = S().goalWeightKg, cur = latestWeight();
    // goal progress
    const g = document.getElementById("goal");
    if (goal != null && sw != null && cur){
      const need = sw - goal, done = sw - cur.kg;
      const pct = need > 0 ? Math.max(0, Math.min(1, done / need)) * 100 : 0;
      g.innerHTML = `<div class="goalbar"><div class="meta"><span>Start ${w1(sw)} ${u}</span><span><b class="num">${pct.toFixed(0)}%</b> to goal</span><span>Goal ${w1(goal)} ${u}</span></div><div class="track" role="progressbar" aria-valuenow="${pct.toFixed(0)}" aria-valuemin="0" aria-valuemax="100"><div style="width:${pct}%"></div></div><div class="meta"><span>${Math.max(0, toDisp(cur.kg - goal)).toFixed(1)} ${u} to go</span></div></div>`;
    } else g.innerHTML = "";
    // summary
    const wk = cur && sw != null ? Math.max(diff(S().startDate, cur.date) / 7, 0) : 0;
    document.getElementById("wSummary").textContent = cur && sw != null && wk >= 1 ? `Avg ${toDisp((sw - cur.kg)/wk).toFixed(2)} ${u}/week` : "";
    // chart
    document.getElementById("chart").innerHTML = chartSvg(list);
    // log
    const rows = [...list].reverse();
    document.getElementById("wLog").innerHTML = rows.length ? `<div class="log-row head"><span>Date</span><span class="r">Weight</span><span class="r">Change</span><span class="note">Note</span><span></span></div>` + rows.map((r,i) => {
      const prev = rows[i+1];
      const d = prev ? r.kg - prev.kg : null;
      const dTxt = d == null ? "" : `<span class="num ${d < 0 ? "delta-down" : d > 0 ? "delta-up" : ""}">${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(toDisp(d)).toFixed(1)}</span>`;
      return `<div class="log-row"><span>${esc(nice(r.date, {month:"short", day:"numeric", year:"numeric"}))}</span><span class="num r">${w1(r.kg)} ${u}</span><span class="r">${dTxt}</span><span class="note">${esc(r.note || "")}</span><button class="ghost" data-del-w="${esc(r.id)}" aria-label="Remove weigh-in">Remove</button></div>`;
    }).join("") : "";
  }

  function chartSvg(list){
    const sw = startWeight();
    const pts = list.map(r => ({date:r.date, kg:r.kg}));
    if (S().startWeightKg != null && !pts.some(p => p.date <= S().startDate)) pts.unshift({date:S().startDate, kg:S().startWeightKg, start:true});
    if (!pts.length) return `<div class="empty"><b>No weigh-ins yet</b>Enter today's starting weight below to begin your progress chart.</div>`;
    const W = Math.max(300, Math.min(680, document.getElementById("chart").clientWidth || 680)), H = W < 480 ? 300 : 340, pl = 40, pr = 12, pt = 20, pb = 72;
    const x0 = S().startDate;
    const last = pts[pts.length-1].date;
    const x1 = [last, todayStr(), addDays(x0, 8*7)].reduce((a,b) => a > b ? a : b);
    const span = Math.max(diff(x0, x1), 7);
    const X = s => pl + (diff(x0, s) / span) * (W - pl - pr);
    const vals = pts.map(p => toDisp(p.kg)); if (S().goalWeightKg != null) vals.push(toDisp(S().goalWeightKg));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const padv = Math.max((hi - lo) * 0.12, 1); lo = Math.floor(lo - padv); hi = Math.ceil(hi + padv);
    const Y = v => pt + (1 - (v - lo) / (hi - lo)) * (H - pt - pb);
    const stepY = niceStep((hi - lo) / 4);
    let g = "";
    // dose scale under the plot: one tick per weekly injection
    const L = stepLen(), steps = S().steps, by = H - pb;
    steps.forEach((mg,i) => {
      const a = addDays(x0, i*L*7); const b = i === steps.length-1 ? x1 : addDays(x0, (i+1)*L*7);
      if (a >= x1) return;
      const xa = X(a), xb = X(b < x1 ? b : x1), c = `var(--d${Math.min(i,3)+1})`;
      if (i) g += `<line x1="${xa.toFixed(1)}" x2="${xa.toFixed(1)}" y1="${pt}" y2="${by}" stroke="var(--line)"/>`;
      g += `<rect x="${xa.toFixed(1)}" y="${by+26}" width="${Math.max(0,xb-xa-3).toFixed(1)}" height="3" rx="1.5" fill="${c}"/>`;
      if (xb - xa > 40) g += `<text x="${xa.toFixed(1)}" y="${by+46}" font-size="12" fill="var(--fg)" font-family="var(--mono)">${mg} mg</text>`;
    });
    for (let w = 0; weekDate(w) <= x1; w++){
      const done = weekStatus(w).k === "done", x = Math.min(X(weekDate(w)) + 1.5, W - pr);
      g += `<rect x="${(x-1.5).toFixed(1)}" y="${by+10}" width="3" height="12" rx="1.5" fill="${done ? `var(--d${Math.min(phaseOfWeek(w),3)+1})` : "var(--tick)"}"/>`;
    }
    // grid
    for (let v = Math.ceil(lo/stepY)*stepY; v <= hi; v += stepY){
      const y = Y(v);
      g += `<line x1="${pl}" x2="${W-pr}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--line)" stroke-width="1"/>`;
      g += `<text x="${pl-8}" y="${(y+4).toFixed(1)}" font-size="12" text-anchor="end" fill="var(--muted)" font-family="var(--mono)">${+v.toFixed(1)}</text>`;
    }
    // x labels, at most seven
    const every = 28 * Math.ceil(span / 28 / 7);
    for (let d = 0; d <= span; d += every){
      const s = addDays(x0, d), x = X(s);
      g += `<text x="${x.toFixed(1)}" y="${by+64}" font-size="12" text-anchor="${x > W - pr - 40 ? "end" : "start"}" fill="var(--muted)">${esc(nice(s))}</text>`;
    }
    // goal
    if (S().goalWeightKg != null){
      const y = Y(toDisp(S().goalWeightKg));
      g += `<line x1="${pl}" x2="${W-pr}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="4 4"/>`;
      g += `<text x="${W-pr}" y="${(y-6).toFixed(1)}" font-size="12" text-anchor="end" fill="var(--muted)">Goal ${+toDisp(S().goalWeightKg).toFixed(1)}</text>`;
    }
    // today
    const tx = X(todayStr());
    if (tx >= pl && tx <= W - pr) g += `<line x1="${tx.toFixed(1)}" x2="${tx.toFixed(1)}" y1="${pt}" y2="${H-pb}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="2 3"/>`;
    // line + area
    const coords = pts.map(p => [X(p.date), Y(toDisp(p.kg))]);
    if (coords.length > 1){
      const line = coords.map((c,i) => `${i ? "L" : "M"}${c[0].toFixed(1)},${c[1].toFixed(1)}`).join("");
      g += `<path d="${line}L${coords[coords.length-1][0].toFixed(1)},${H-pb}L${coords[0][0].toFixed(1)},${H-pb}Z" fill="var(--accent)" opacity=".07"/>`;
      g += `<path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    coords.forEach((c,i) => {
      const lastPt = i === coords.length - 1;
      g += `<circle cx="${c[0].toFixed(1)}" cy="${c[1].toFixed(1)}" r="${lastPt ? 5 : 3.2}" fill="${lastPt ? "var(--accent)" : "var(--card)"}" stroke="var(--accent)" stroke-width="2"><title>${esc(nice(pts[i].date))}: ${toDisp(pts[i].kg).toFixed(1)} ${U()}</title></circle>`;
    });
    const lc = coords[coords.length-1];
    g += `<text x="${Math.min(lc[0], W-pr-4).toFixed(1)}" y="${(lc[1]-11).toFixed(1)}" font-size="14" text-anchor="${lc[0] > W-80 ? "end" : "middle"}" fill="var(--fg)" font-weight="500" font-family="var(--mono)">${toDisp(pts[pts.length-1].kg).toFixed(1)}</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight over time with dose phases">${g}</svg>`;
  }
  function niceStep(raw){
    const p = Math.pow(10, Math.floor(Math.log10(raw || 1))); const n = raw / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }

  function fillSettings(){
    const s = S(), u = U();
    const set = (id, v) => { const el = document.getElementById(id); if (document.activeElement !== el) el.value = v ?? ""; };
    set("sStart", s.startDate);
    document.querySelectorAll(".seg-ctl button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.unit === u)));
    set("sStartW", s.startWeightKg != null ? toDisp(s.startWeightKg).toFixed(1) : "");
    set("sGoal", s.goalWeightKg != null ? toDisp(s.goalWeightKg).toFixed(1) : "");
    set("sHeight", s.heightCm ?? ""); set("sWeeks", s.weeksPerStep);
    document.getElementById("sStartWL").textContent = `Starting weight (${u})`;
    document.getElementById("sGoalL").textContent = `Goal weight (${u})`;
  }

  // ---------- dose dialog ----------
  const dlg = document.getElementById("doseDlg");
  let dlgWeek = null;
  function suggestedSite(){
    const withSite = [...state.doses].filter(d => d.site).sort((a,b) => a.date < b.date ? -1 : 1);
    if (!withSite.length) return SITES[0];
    const i = SITES.indexOf(withSite[withSite.length-1].site);
    return SITES[(i + 1) % SITES.length];
  }
  function openDose(week){
    dlgWeek = week;
    const sug = suggestedSite();
    document.getElementById("dTitle").textContent = week != null ? `Log week ${week+1} dose` : "Log a dose";
    const date = week != null && weekDate(week) > todayStr() ? todayStr() : (week != null ? (diff(weekDate(week), todayStr()) <= 3 ? todayStr() : weekDate(week)) : todayStr());
    document.getElementById("dDate").value = date;
    document.getElementById("dMg").value = String(week != null ? mgForWeek(week) : mgForWeek(Math.max(0, currentWeek())));
    document.getElementById("dNote").value = "";
    document.getElementById("sites").innerHTML = SITES.map((s,i) => `<label class="${s === sug ? "suggest" : ""}"><input type="radio" name="site" id="site${i}" value="${s}"${s === sug ? " checked" : ""}>${s}</label>`).join("");
    try { dlg.showModal(); } catch { dlg.setAttribute("open", ""); }
  }
  document.getElementById("dCancel").addEventListener("click", () => dlg.close());
  document.getElementById("dForm").addEventListener("submit", e => {
    e.preventDefault();
    const date = document.getElementById("dDate").value;
    if (!date) return;
    let week = dlgWeek;
    if (week == null){
      const w = Math.round(diff(S().startDate, date) / 7);
      week = w >= 0 && !state.doses.some(d => d.week === w) ? w : null;
    }
    const site = (document.querySelector('input[name="site"]:checked') || {}).value || null;
    state.doses = state.doses.filter(d => !(week != null && d.week === week));
    state.doses.push({ id: uid(), week, date, mg: parseFloat(document.getElementById("dMg").value), site, note: document.getElementById("dNote").value.trim() });
    dlg.close(); render(); save();
  });
  document.getElementById("logExtra").addEventListener("click", () => openDose(null));

  // ---------- delegated clicks (log / remove with confirm) ----------
  document.addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.log != null){ openDose(+b.dataset.log); return; }
    const delId = b.dataset.delDose || b.dataset.delW;
    if (delId){
      if (!b.classList.contains("danger")){
        b.classList.remove("ghost"); b.classList.add("danger"); b.textContent = "Confirm";
        setTimeout(() => { if (b.isConnected){ b.classList.remove("danger"); b.classList.add("ghost"); b.textContent = "Remove"; } }, 3500);
        return;
      }
      if (b.dataset.delDose) state.doses = state.doses.filter(d => d.id !== delId);
      else state.weights = state.weights.filter(w => w.id !== delId);
      render(); save();
    }
  });

  // ---------- weight form ----------
  document.getElementById("wDate").value = todayStr();
  document.getElementById("wForm").addEventListener("submit", e => {
    e.preventDefault();
    const date = document.getElementById("wDate").value;
    const v = parseFloat(document.getElementById("wVal").value);
    if (!date || !isFinite(v)) return;
    const kg = Math.round(fromDisp(v) * 100) / 100;
    state.weights = state.weights.filter(w => w.date !== date);
    state.weights.push({ id: uid(), date, kg, note: document.getElementById("wNote").value.trim() });
    if (S().startWeightKg == null && date <= addDays(S().startDate, 3)) S().startWeightKg = kg;
    document.getElementById("wVal").value = ""; document.getElementById("wNote").value = "";
    render(); save();
  });

  // ---------- settings ----------
  document.querySelectorAll(".seg-ctl button").forEach(b => b.addEventListener("click", () => {
    if (S().unit === b.dataset.unit) return;
    S().unit = b.dataset.unit; render(); save();
  }));
  document.getElementById("sForm").addEventListener("submit", e => {
    e.preventDefault();
    const s = S();
    const num = id => { const v = parseFloat(document.getElementById(id).value); return isFinite(v) ? v : null; };
    const start = document.getElementById("sStart").value; if (start) s.startDate = start;
    const sw = num("sStartW"), gw = num("sGoal");
    s.startWeightKg = sw != null ? Math.round(fromDisp(sw)*100)/100 : null;
    s.goalWeightKg = gw != null ? Math.round(fromDisp(gw)*100)/100 : null;
    s.heightCm = num("sHeight");
    const wk = num("sWeeks"); s.weeksPerStep = wk ? Math.max(1, Math.min(12, Math.round(wk))) : 4;
    render(); save();
  });

  let chartW = 0;
  new ResizeObserver(() => {
    const el = document.getElementById("chart"), w = Math.round(el.clientWidth);
    if (w && w !== chartW){ chartW = w; el.innerHTML = chartSvg(sortedWeights()); }
  }).observe(document.getElementById("chart"));

  // ---------- backup ----------
  $("exportBtn").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: "application/json" }));
    a.download = `tirzepatide-backup-${todayStr()}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  });
  let pendingImport = null;
  function resetImport(){ pendingImport = null; $("importBtn").textContent = "Import backup"; $("importBtn").classList.remove("danger"); }
  $("importBtn").addEventListener("click", () => {
    if (!pendingImport){ $("importFile").value = ""; $("importFile").click(); return; }
    state = pendingImport; resetImport();
    $("backupMsg").textContent = `Imported ${state.doses.length} doses and ${state.weights.length} weigh-ins.`;
    render(); save();
  });
  $("importFile").addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return;
    resetImport(); $("backupMsg").className = "msg";
    try {
      const d = JSON.parse(await f.text());
      if (!d || !Array.isArray(d.doses) || !Array.isArray(d.weights)) throw 0;
      pendingImport = normalize(d);
      $("importBtn").textContent = "Replace my entries"; $("importBtn").classList.add("danger");
      $("backupMsg").textContent = `This file has ${pendingImport.doses.length} doses and ${pendingImport.weights.length} weigh-ins. Importing replaces everything in your tracker now.`;
    } catch { $("backupMsg").className = "msg err"; $("backupMsg").textContent = "That file isn't a tracker backup. Choose the .json file you downloaded."; }
  });

  // ---------- sign-in ----------
  const cfg = window.TRACKER_CONFIG || {};
  let authMode = "in"; // in, up, forgot, reset
  const show = id => ["auth","loading","app"].forEach(x => { $(x).hidden = x !== id; });
  function authMsg(t, err){ $("authMsg").textContent = t; $("authMsg").className = "msg" + (err ? " err" : ""); }
  function setAuth(m){
    authMode = m; authMsg("");
    const T = {
      in:     ["Sign in to see your doses and weigh-ins.", "Sign in", "Create an account"],
      up:     ["Create an account to start your log.", "Create account", "I have an account"],
      forgot: ["Enter your email and we'll send a link to set a new password.", "Send link", "Back to sign in"],
      reset:  ["Choose a new password.", "Save password", ""]
    }[m];
    $("authLead").textContent = T[0]; $("authBtn").textContent = T[1]; $("toggleAuth").textContent = T[2];
    $("toggleAuth").hidden = m === "in" && !cfg.signups;
    $("emailField").hidden = m === "reset"; $("passField").hidden = m === "forgot";
    $("authLinks").hidden = m === "reset"; $("forgot").hidden = m !== "in";
    $("passLabel").textContent = m === "up" || m === "reset" ? "Password (at least 8 characters)" : "Password";
    $("password").autocomplete = m === "up" || m === "reset" ? "new-password" : "current-password";
    $("password").value = "";
    show("auth");
  }
  $("toggleAuth").addEventListener("click", () => setAuth(authMode === "in" ? "up" : "in"));
  $("forgot").addEventListener("click", () => setAuth("forgot"));
  function friendly(e){
    return ({
      invalid_credentials: "That email and password don't match. Try again or reset your password.",
      email_not_confirmed: "Confirm your email first. Open the link we sent you, then sign in.",
      user_already_exists: "That email already has an account. Sign in instead.",
      weak_password: "That password is too easy to guess. Try a longer one.",
      same_password: "That's your current password. Choose a different one.",
      signup_disabled: "New accounts are turned off for this site.",
      over_email_send_rate_limit: "Too many emails sent. Wait an hour and try again.",
      over_request_rate_limit: "Too many tries. Wait a few minutes and try again.",
      email_address_not_authorized: "This site can't send email to that address yet."
    })[e.code] || (e.status ? e.message : "Can't reach the server. Check your connection and try again.");
  }
  $("authForm").addEventListener("submit", async e => {
    e.preventDefault();
    const email = $("email").value.trim(), password = $("password").value, m = authMode;
    if (m !== "reset" && !/^\S+@\S+\.\S+$/.test(email)){ authMsg("Enter your email address.", true); return $("email").focus(); }
    if (m !== "forgot" && !password){ authMsg("Enter your password.", true); return $("password").focus(); }
    if ((m === "up" || m === "reset") && password.length < 8){ authMsg("Use at least 8 characters.", true); return $("password").focus(); }
    const back = location.origin + location.pathname;
    $("authBtn").disabled = true; authMsg("One moment…");
    try {
      let r;
      if (m === "in") r = await sb.auth.signInWithPassword({ email, password });
      else if (m === "up") r = await sb.auth.signUp({ email, password, options: { emailRedirectTo: back } });
      else if (m === "forgot") r = await sb.auth.resetPasswordForEmail(email, { redirectTo: back });
      else r = await sb.auth.updateUser({ password });
      if (r.error) throw r.error;
      if (m === "up" && !r.data.session){ setAuth("in"); authMsg("Check your email for a link to confirm your account, then sign in. If you already have an account, just sign in."); }
      else if (m === "forgot") authMsg("If that email has an account, a link is on its way.");
      else if (m === "reset"){ recovering = false; authMsg(""); const u = r.data.user; userId = null; enter(u); }
      else authMsg("");
    } catch (x){ authMsg(friendly(x), true); }
    finally { $("authBtn").disabled = false; }
  });

  let recovering = false;
  function leave(){
    userId = null; rev = null; ready = false; dirty = false; lastSave = null; state = makeDefault();
    resetImport(); $("backupMsg").textContent = ""; $("who").textContent = "";
    if (dlg.open) dlg.close();
    render(); setAuth("in");
  }
  async function enter(user){
    if (userId === user.id) return;
    userId = user.id; rev = null; ready = false; dirty = false; lastSave = null;
    $("loadMsg").textContent = "Loading your entries…"; $("loadMsg").className = "msg"; $("retry").hidden = true; show("loading");
    try {
      const row = await fetchRow();
      if (userId !== user.id) return;
      state = normalize(row && row.data); rev = row ? row.rev : null; ready = true;
      $("who").textContent = user.email || ""; $("password").value = "";
      show("app"); render(); setStatus("ok", row ? "Saved" : "Ready");
    } catch {
      if (userId !== user.id) return;
      // Stay out of the app: saving over entries we couldn't read would lose them.
      userId = null;
      $("loadMsg").textContent = "Couldn't load your entries. Check your connection."; $("loadMsg").className = "msg err";
      $("retry").hidden = false; $("retry").onclick = () => enter(user);
    }
  }
  // ---------- dose schedule fold ----------
  // Closed by default when the panels stack, so weight progress is within reach on a phone.
  function foldSchedule(open){ $("schedule").hidden = !open; $("schedToggle").setAttribute("aria-expanded", String(open)); }
  const stacked = matchMedia("(max-width:960px)");
  foldSchedule(!stacked.matches);
  stacked.addEventListener("change", e => foldSchedule(!e.matches));
  $("schedToggle").addEventListener("click", () => foldSchedule($("schedule").hidden));

  $("signOut").addEventListener("click", async () => {
    if (writing || dirty){ setStatus("err", "Still saving. Try again in a moment"); if (!writing) save(); return; }
    await sb.auth.signOut({ scope: "local" });
    if (userId) leave();
  });

  if (!cfg.url || !cfg.key){ $("loadMsg").textContent = "This site isn't connected to its database yet. Add the project URL and key to config.js."; return; }
  const linkError = new URLSearchParams(location.hash.slice(1)).get("error_code");
  sb = supabase.createClient(cfg.url, cfg.key);
  sb.auth.onAuthStateChange((event, session) => {
    // Supabase holds a lock during this callback, so do the work after it returns.
    setTimeout(() => {
      if (event === "PASSWORD_RECOVERY"){ recovering = true; userId = null; ready = false; setAuth("reset"); return; }
      if (recovering) return;
      if (session) enter(session.user);
      else if (event === "SIGNED_OUT" || event === "INITIAL_SESSION"){
        leave();
        if (linkError && event === "INITIAL_SESSION"){ authMsg("That link has expired or was already used. Request a new one.", true); history.replaceState(null, "", location.pathname); }
      }
    }, 0);
  });

})();
