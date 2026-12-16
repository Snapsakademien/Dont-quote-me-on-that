// One-time backfill: gives every quote without a `number` the next number, oldest first.
// Run in the browser console on the live site while logged in. Safe to re-run.
(async function () {
  var snap = await db.collection("quotes").orderBy("datetime", "asc").get();
  var n = 0, updates = [];
  snap.docs.forEach(function (doc) {
    n++;
    if (doc.data().number !== n) {
      updates.push({ ref: doc.ref, number: n });
    }
  });
  console.log(snap.size + " quotes, " + updates.length + " need a number");
  for (var i = 0; i < updates.length; i += 400) {
    var batch = db.batch();
    updates.slice(i, i + 400).forEach(function (u) { batch.update(u.ref, { number: u.number }); });
    await batch.commit();
  }
  console.log("Done");
})();
