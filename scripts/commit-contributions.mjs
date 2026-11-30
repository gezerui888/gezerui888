const DAY = 86_400_000;

class CommitTotalMismatch extends Error {}

function commitCount(rows) {
  return rows.reduce((total, row) => total + row.contributions.totalCount, 0);
}

export async function completeCommitRows(window, { from, to }, fetchWindow) {
  const { commitContributionsByRepository: rows, totalCommitContributions: total } = window;
  const count = commitCount(rows);
  if (count === total) return rows;

  const firstDay = Math.floor(Date.parse(from) / DAY);
  const lastDay = Math.floor(Date.parse(to) / DAY);
  if (firstDay === lastDay) {
    throw new Error(`Incomplete commit data for ${from.slice(0, 10)}. Expected ${total} commits, received ${count}.`);
  }

  // GitHub groups commits by day. Keep each UTC day in one query.
  const split = Math.ceil((firstDay + lastDay) / 2) * DAY;
  const earlier = { from, to: new Date(split - 1000).toISOString() };
  const later = { from: new Date(split).toISOString(), to };
  const earlierRows = await completeCommitRows(await fetchWindow(earlier), earlier, fetchWindow);
  const laterRows = await completeCommitRows(await fetchWindow(later), later, fetchWindow);
  // The renderer adds repeated repository rows across the two date ranges.
  const completeRows = [...earlierRows, ...laterRows];
  const completeCount = commitCount(completeRows);
  if (completeCount !== total) {
    throw new CommitTotalMismatch(`Commit totals differ for ${from.slice(0, 10)} to ${to.slice(0, 10)}: expected ${total} commits, received ${completeCount}.`);
  }
  return completeRows;
}

export async function reconcileCommitWindow(window, range, { fetchCommitWindow, refetchWindow }) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const rows = await completeCommitRows(window, range, fetchCommitWindow);
      return { ...window, commitContributionsByRepository: rows };
    } catch (error) {
      if (!(error instanceof CommitTotalMismatch)) throw error;
      if (attempt > 0) throw new Error(error.message);
    }
    // GitHub can add commits for the current day between queries.
    window = await refetchWindow();
  }
}
