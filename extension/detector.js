// Decides when a Beast Academy lesson has been finished and how many
// problems were answered correctly, from the traffic ba-hook.js forwards.
//
// STATUS: placeholder. The real rules get written from a HAR recording of a
// lesson, once we know which request/response carries the results. Until
// then nothing is credited automatically and the parent page is used.
//
// Contract: MathMinutesDetector.feed(evt) is called for every network event
// ({kind, url, method, status, reqBody, body, t}). When a lesson completes it
// returns { lesson, correct, total, note } (lesson must be a stable ID for the
// lesson, so retakes can only earn the improvement). Otherwise returns null.
window.MathMinutesDetector = (() => {
  const parse = s => { try { return JSON.parse(s); } catch (e) { return null; } };

  function feed(evt) {
    // eslint-disable-next-line no-unused-vars
    const data = parse(evt.body);
    // TODO: match the lesson-results response once we have the HAR, e.g.
    // if (/\/lesson\/\d+\/finish/.test(evt.url) && data && data.results) {
    //   return { lesson: String(data.lessonId), correct: data.correctCount,
    //            total: data.problemCount, note: data.lessonTitle };
    // }
    return null;
  }

  return { feed };
})();
