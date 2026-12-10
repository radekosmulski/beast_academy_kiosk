// Decides when a Beast Academy lesson has been finished and how many
// problems were answered correctly, from the traffic ba-hook.js forwards.
//
// How Beast Academy reports a lesson (from a HAR capture, Dec 2026):
//   POST /api/trainer/result/byBlockID          lesson starts (new result id)
//   POST /api/trainer/result/update             after every answer
//   POST /api/trainer/result/completedByBlockID results screen, returns
//        { block: {id, displayName, ...},
//          lastCompletedResultID,
//          results: [ { id, finishStatus: "completed", finishedAt, stars,
//                       progress: { problems: [ {outcome: "correct" | "incorrect"} ] } },
//                     ...older attempts of the same lesson ] }
//
// We credit the most recent completed result, but only if it finished in the
// last 30 minutes (so opening an old lesson's results page earns nothing) and
// only once per result id (the server also refuses a result id it has seen).
//
// It's a retake if the response also lists an earlier completed attempt of
// the same lesson (Beast Academy returns all of them, e.g. one from weeks ago).
//
// Contract: MathMinutesDetector.feed(evt) gets every forwarded network event
// ({kind, url, method, status, reqBody, body, t}) and returns
// { lesson, attempt, correct, total, note, repeat } when a lesson completes,
// else null.
window.MathMinutesDetector = (() => {
  const RECENT_MS = 30 * 60 * 1000;
  const COMPLETED_URL = /\/api\/trainer\/result\/completed/i;
  const seen = new Set();

  const parse = s => { try { return JSON.parse(s); } catch (e) { return null; } };

  function latestCompleted(data) {
    const results = (data.results || []).filter(r => r && r.finishStatus === "completed" && r.finishedAt);
    const byId = results.find(r => data.lastCompletedResultID != null && r.id == data.lastCompletedResultID);
    if (byId) return byId;
    return results.sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))[0] || null;
  }

  function feed(evt) {
    if (evt.kind !== "http" || evt.status !== 200 || !COMPLETED_URL.test(evt.url || "")) return null;
    const data = parse(evt.body);
    if (!data || !Array.isArray(data.results)) return null;

    const r = latestCompleted(data);
    if (!r) return null;
    if (Date.now() - Date.parse(r.finishedAt) > RECENT_MS) return null;
    if (seen.has(r.id)) return null;
    seen.add(r.id);

    const problems = (r.progress && r.progress.problems) || [];
    const correct = problems.filter(p => p && p.outcome === "correct").length;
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

  return { feed };
})();
