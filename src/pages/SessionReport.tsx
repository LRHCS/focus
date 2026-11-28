import { useEffect, useState } from "react";
import { Card, CATEGORY_COLOR, Stat, UnclassifiedList } from "../components/ui";
import { formatDuration, getSession, summarize, timeByApp, type SessionDetail } from "../lib/session";

/** Report shown after a session. The full version with score + insights comes in M7/M8. */
export default function SessionReport({ id, onClose }: { id: number; onClose: () => void }) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const load = () => getSession(id).then(setDetail);
  useEffect(() => {
    load();
  }, [id]);
  if (!detail) return null;

  const s = summarize(detail.phases);
  const { session } = detail;
  const time = (ms: number, seconds = false) =>
    new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: seconds ? "2-digit" : undefined });
  const apps = timeByApp(detail.events);
  const maxMs = apps[0]?.ms ?? 1;

  return (
    <Card title="Session report">
      <p className="-mt-3 text-sm text-slate-400">
        {new Date(session.started_at).toLocaleDateString()} · {time(session.started_at)}–
        {session.ended_at ? time(session.ended_at) : "…"}
        {session.task_label && ` · ${session.task_label}`}
      </p>

      <dl className="mt-6 grid grid-cols-2 gap-4">
        <Stat label="Focus time" value={formatDuration(s.focusMs)} />
        <Stat label="Focus blocks" value={`${s.focusBlocksCompleted} completed / ${s.focusBlocksStarted} started`} />
        <Stat label="Break time" value={formatDuration(s.breakMs)} />
        <Stat label="Waiting after breaks" value={formatDuration(s.waitingMs)} />
        <Stat label="Paused" value={formatDuration(s.pausedMs)} />
        <Stat
          label="Avg. self-rating"
          value={s.avgRating === null ? "–" : `${s.avgRating.toFixed(1)} / 5 (${s.ratings.join(", ")})`}
        />
      </dl>

      <h3 className="mt-8 text-sm font-medium text-slate-300">Time by app / site</h3>
      <ul className="mt-2 space-y-1 text-sm">
        {apps.slice(0, 10).map((a) => (
          <li key={a.app} className="flex items-center gap-3">
            <span className="w-44 truncate" title={a.app}>
              {a.app}
            </span>
            <span
              className={`h-2 rounded ${CATEGORY_COLOR[a.category]}`}
              style={{ width: `${(a.ms / maxMs) * 200}px` }}
              title={a.category}
            />
            <span className="text-slate-400">{formatDuration(a.ms)}</span>
          </li>
        ))}
        {apps.length === 0 && <li className="text-slate-500">No activity recorded.</li>}
      </ul>

      <h3 className="mt-8 text-sm font-medium text-slate-300">Unclassified in this session</h3>
      <div className="mt-2">
        <UnclassifiedList sessionId={id} onChange={load} />
      </div>

      <details className="mt-6 text-sm">
        <summary className="cursor-pointer text-slate-400">All tracked events ({detail.events.length})</summary>
        <table className="mt-2 w-full text-left text-xs">
          <tbody>
            {detail.events.map((e) => (
              <tr key={e.id} className="border-t border-slate-800">
                <td className="py-1 pr-2 text-slate-400">{time(e.started_at, true)}</td>
                <td className="pr-2 text-slate-400">{Math.round((e.ended_at - e.started_at) / 1000)} s</td>
                <td className="pr-2">
                  <span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${CATEGORY_COLOR[e.category]}`} />
                  {e.domain ?? e.app}
                </td>
                <td className="max-w-xs truncate text-slate-400">{e.title ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>

      <button onClick={onClose} className="mt-6 rounded bg-slate-700 px-4 py-2 hover:bg-slate-600">
        Back
      </button>
    </Card>
  );
}
