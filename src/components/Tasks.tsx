/** Task UI: typing tasks, the Notion picker (due tasks), the queue editor, and the running session's current task. */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDown, ArrowUp, Check, ListPlus, RefreshCw, SkipForward, X } from "lucide-react";
import { Button, TextInput } from "./ui";
import { dueLabel, move, notion, type NotionConfig, type Task } from "../lib/notion";
import { completeCurrent, getNotionConfig, isLocal, localTask, skipCurrent, tasks, useSessionTasks } from "../lib/tasks";

/** The saved Notion setup (undefined while loading, null if not set up). */
export function useNotionConfig(): NotionConfig | null | undefined {
  const [cfg, setCfg] = useState<NotionConfig | null | undefined>(undefined);
  useEffect(() => {
    getNotionConfig().then(setCfg).catch(() => setCfg(null));
  }, []);
  return cfg;
}

function Due({ due }: { due: string | null }) {
  const label = dueLabel(due, Date.now());
  if (!label) return null;
  return <span className={`shrink-0 font-mono text-[11px] ${label.startsWith("Overdue") ? "text-danger" : "text-muted"}`}>{label}</span>;
}

/** Type a task and press Enter to add it (works without Notion). */
export function TaskAdder({ onAdd, autoFocus }: { onAdd: (t: Task) => void; autoFocus?: boolean }) {
  const [text, setText] = useState("");
  const add = () => {
    if (!text.trim()) return;
    onAdd(localTask(text));
    setText("");
  };
  return (
    <div className="flex gap-2">
      <TextInput
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation(); // don't also start the session
            add();
          }
        }}
        placeholder="Add a task, press Enter"
        maxLength={500}
        autoFocus={autoFocus}
      />
      <Button icon={ListPlus} onClick={add} disabled={!text.trim()} aria-label="Add task" className="px-2.5" />
    </div>
  );
}

/** Open tasks from Notion (due within 7 days, or all). Click one to add it. */
export function TaskPicker({ cfg, exclude, onPick }: { cfg: NotionConfig; exclude: string[]; onPick: (t: Task) => void }) {
  const [all, setAll] = useState(false);
  const [list, setList] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    setError(null);
    notion
      .tasks(cfg, all)
      .then(setList)
      .catch((e) => setError(String(e)));
  };
  useEffect(load, [cfg.dataSourceId, all]);

  const shown = (list ?? []).filter((t) => !exclude.includes(t.page_id));
  return (
    <div className="rounded-[3px] border border-line">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="label flex-1">{cfg.dataSourceName || "Notion"} · {all ? "all open" : "next 7 days"}</span>
        <button onClick={() => setAll(!all)} className="text-[12px] text-muted hover:text-fg">
          {all ? "Due soon" : "Show all"}
        </button>
        <button onClick={load} className="text-muted hover:text-fg" title="Reload">
          <RefreshCw size={12} />
        </button>
      </div>
      <ul className="max-h-48 overflow-y-auto">
        {error && <li className="px-3 py-2 text-[12.5px] text-danger">Couldn't load tasks. {error}</li>}
        {!error && list === null && <li className="px-3 py-2 text-[12.5px] text-muted">Loading…</li>}
        {!error && list !== null && shown.length === 0 && <li className="px-3 py-2 text-[12.5px] text-muted">Nothing {all ? "open" : "due soon"}.</li>}
        {shown.map((t) => (
          <li key={t.page_id}>
            <button onClick={() => onPick(t)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-hover">
              <ListPlus size={13} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate">{t.title}</span>
              <Due due={t.due} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ordered list of tasks with move up / down / remove. */
export function QueueEditor({ items, onChange, empty }: { items: Task[]; onChange: (items: Task[]) => void; empty?: string }) {
  if (items.length === 0) return empty ? <p className="text-[12.5px] text-muted">{empty}</p> : null;
  return (
    <ol className="divide-y divide-line rounded-[3px] border border-line">
      {items.map((t, i) => (
        <li key={t.page_id} className="flex items-center gap-2 px-3 py-1.5 text-[13px]">
          <span className="w-5 font-mono text-[11px] text-faint">{i + 1}</span>
          <span className="min-w-0 flex-1 truncate">{t.title}</span>
          <Due due={t.due} />
          <IconButton title="Earlier" onClick={() => onChange(move(items, i, i - 1))} disabled={i === 0} icon={ArrowUp} />
          <IconButton title="Later" onClick={() => onChange(move(items, i, i + 1))} disabled={i === items.length - 1} icon={ArrowDown} />
          <IconButton title="Remove" onClick={() => onChange(items.filter((_, j) => j !== i))} icon={X} />
        </li>
      ))}
    </ol>
  );
}

function IconButton({ icon: Icon, ...rest }: { icon: typeof X; title: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button {...rest} className="text-muted hover:text-fg disabled:opacity-25">
      <Icon size={13} />
    </button>
  );
}

/** Running session (main window): current task with ✓ Done / Skip, the queue, and adding tasks. */
export function SessionTasksPanel() {
  const cfg = useNotionConfig();
  const state = useSessionTasks();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!state) return null;

  const act = (f: () => Promise<unknown>) => f().catch((e) => setError(String(e)));
  const { current, queue } = state;
  const add = (t: Task) => act(() => (current ? tasks.setQueue([...queue, t]) : tasks.start(t)));
  const exclude = [...queue.map((t) => t.page_id), ...(current ? [current.page_id] : [])];

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-[3px] border border-line bg-panel px-4 py-3">
        <div className="label">Current task</div>
        {current ? (
          <>
            <div className="mt-1 text-[15px] font-medium">{current.title}</div>
            <div className="mt-3 flex gap-2">
              <Button variant="primary" icon={Check} onClick={() => act(completeCurrent)}>
                Done
              </Button>
              <Button icon={SkipForward} onClick={() => act(skipCurrent)}>
                Skip
              </Button>
            </div>
          </>
        ) : (
          <div className="mt-1 text-[13px] text-muted">None. {queue.length ? "" : "Add one below."}</div>
        )}
        {!current && queue[0] && (
          <Button className="mt-3" onClick={() => act(() => tasks.start(queue[0]))}>
            Start “{queue[0].title}”
          </Button>
        )}
      </div>
      {error && <p className="text-[12.5px] text-danger">{error}</p>}
      {queue.length > 0 && (
        <div>
          <div className="label mb-1.5">Up next</div>
          <QueueEditor items={queue} onChange={(q) => act(() => tasks.setQueue(q))} />
        </div>
      )}
      {adding ? (
        <div className="flex flex-col gap-2">
          <TaskAdder onAdd={add} autoFocus />
          {cfg && <TaskPicker cfg={cfg} exclude={exclude} onPick={add} />}
        </div>
      ) : (
        <Button variant="ghost" icon={ListPlus} onClick={() => setAdding(true)} className="self-start">
          Add task
        </Button>
      )}
    </div>
  );
}

/** Mini timer: one line with the current task and a ✓ button. */
export function MiniTask() {
  const state = useSessionTasks();
  const [busy, setBusy] = useState(false);
  if (!state) return null;
  const { current, queue } = state;
  if (!current) {
    if (queue.length === 0) return null;
    return (
      <button onClick={() => tasks.start(queue[0])} className="mt-1 truncate text-left text-[12px] text-muted hover:text-fg">
        ▸ Start “{queue[0].title}”
      </button>
    );
  }
  const done = async () => {
    setBusy(true);
    try {
      await completeCurrent();
      // Queue empty → open the main window to choose the next task.
      if (queue.length === 0) await invoke("show_main_window");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1 flex items-center gap-2">
      <span className="min-w-0 flex-1 truncate text-[12.5px]" title={current.title}>
        {current.title}
      </span>
      <button
        onClick={done}
        disabled={busy}
        title={isLocal(current) ? "Done: tick it off and take the next task" : "Done: tick it off in Notion and take the next task"}
        className="flex h-5 shrink-0 items-center gap-1 rounded-[3px] border border-line px-1.5 text-[11px] text-fg hover:border-accent hover:text-accent disabled:opacity-40"
      >
        <Check size={11} strokeWidth={2.5} />
        Done
      </button>
    </div>
  );
}
