// Decides when a Beast Academy lesson or Lab set has been finished and how
// many problems were answered correctly, from the traffic ba-hook.js forwards.
//
// LESSONS (from a HAR capture, Dec 2026):
//   POST /api/trainer/result/byBlockID          lesson starts (new result id)
//   POST /api/trainer/result/update             after every answer
//   POST /api/trainer/result/completedByBlockID results screen, returns
//        { block: {id, displayName, ...},
//          lastCompletedResultID,
//          results: [ { id, finishStatus: "completed", finishedAt, stars,
//                       progress: { problems: [ {outcome: "correct" | "incorrect"} ] } },
//                     ...older attempts of the same lesson ] }
//   We credit the most recent completed result, but only if it finished in
//   the last 30 minutes (so opening an old lesson's results page earns
//   nothing). It's a retake if the response lists an earlier completed attempt.
//
// LAB SETS (from a HAR capture, Dec 2026) have no "completed" request:
//   POST /api/lab/result/byBlockID   set starts; response has block.displayName
//                                    and result.id
//   POST /api/trainer/result/update  after every answer; the REQUEST body has
//        { resultSource: {type: "lab", blockID},
//          result: { id, isFirst, progress: { problems: [ {outcome} ] } } }
//   The set is done when every problem has an outcome (an outcome is only set
//   once a problem is finished). It's a retake when result.isFirst is false.
//
// Every result id is credited at most once (the server refuses repeats too).
//
// Contract: MathMinutesDetector.feed(evt) gets every forwarded network event
// ({kind, url, method, status, reqBody, body, t}) and returns
// { lesson, attempt, correct, total, note, repeat } when something completes,
// else null.
window.MathMinutesDetector = (() => {
  const RECENT_MS = 30 * 60 * 1000;
  const COMPLETED_URL = /\/api\/trainer\/result\/completed/i;
  const UPDATE_URL = /\/api\/trainer\/result\/update/i;
  const LAB_START_URL = /\/api\/lab\/result\/byBlockID/i;
  const seen = new Set();
  const labNames = new Map(); // lab blockID -> display name

  const parse = s => { try { return JSON.parse(s); } catch (e) { return null; } };
  const countCorrect = problems => problems.filter(p => p && p.outcome === "correct").length;

  function latestCompleted(data) {
    const results = (data.results || []).filter(r => r && r.finishStatus === "completed" && r.finishedAt);
    const byId = results.find(r => data.lastCompletedResultID != null && r.id == data.lastCompletedResultID);
    if (byId) return byId;
    return results.sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))[0] || null;
  }

  function lessonCompleted(data) {
    if (!data || !Array.isArray(data.results)) return null;
    const r = latestCompleted(data);
    if (!r) return null;
    if (Date.now() - Date.parse(r.finishedAt) > RECENT_MS) return null;
    if (seen.has(r.id)) return null;
    seen.add(r.id);

    const problems = (r.progress && r.progress.problems) || [];
    const correct = countCorrect(problems);
    const total = problems.length || (r.setList && r.setList.problemsPerSet) || null;
    const block = data.block || {};
    const blockID = block.id != null ? block.id : r.objectID;
    const name = block.displayName || "Lesson " + blockID;
    const stars = typeof r.stars === "number" && r.stars > 0 ? " " + "★".repeat(r.stars) : "";
    const repeat = data.results.some(x => x && x.id != r.id && x.finishStatus === "completed");

    return {
      lesson: "block:" + blockID,
      attempt: "result:" + r.id,
      correct,
      total,
      note: `${name} · ${correct}/${total} correct${stars}`,
      repeat,
    };
  }

  function labUpdate(req) {
    if (!req || !req.result || !req.resultSource || req.resultSource.type !== "lab") return null;
    const r = req.result;
    const problems = (r.progress && r.progress.problems) || [];
    if (!problems.length || problems.some(p => !p || p.outcome == null)) return null; // not done yet
    if (seen.has(r.id)) return null;
    seen.add(r.id);

    const blockID = req.resultSource.blockID != null ? req.resultSource.blockID : req.blockID;
    const correct = countCorrect(problems);
    const name = labNames.get(String(blockID)) || "Lab puzzle " + blockID;
    return {
      lesson: "lab:" + blockID,
      attempt: "result:" + r.id,
      correct,
      total: problems.length,
      note: `🧪 ${name} · ${correct}/${problems.length} correct`,
      repeat: r.isFirst === false,
    };
  }

  function feed(evt) {
    if (evt.kind !== "http" || evt.status !== 200 || !evt.url) return null;

    if (LAB_START_URL.test(evt.url)) {
      const data = parse(evt.body);
      if (data && data.block && data.block.id != null) {
        labNames.set(String(data.block.id), data.block.displayName || "");
      }
      return null;
    }
    if (UPDATE_URL.test(evt.url)) return labUpdate(parse(evt.reqBody));
    if (COMPLETED_URL.test(evt.url)) return lessonCompleted(parse(evt.body));
    return null;
  }

  return { feed };
})();
