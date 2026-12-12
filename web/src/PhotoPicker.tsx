// Pick photos by hand from the whole library, newest first, a month at a time.
// Click a photo to select it, shift-click to select a run, or select a whole day from its date.

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { api, ApiError, problemText, thumbUrl, type TimelineMonth, type TimelinePhoto } from './api.ts';

const MIN_PHOTOS = 20;
const TILE = 132;
const GAP = 4;
const STORE = 'pb.selection';

function loadSelection(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(STORE) ?? '[]'));
  } catch {
    return new Set();
  }
}

export function PhotoPicker({ onMake }: { onMake: (assetIds: string[]) => void }) {
  const [months, setMonths] = useState<TimelineMonth[] | null>(null);
  const [problem, setProblem] = useState('');
  const [photos, setPhotos] = useState<Record<string, TimelinePhoto[]>>({});
  // Kept in the browser, so a refresh or a trip back from another page doesn't lose the picks.
  const [selected, setSelected] = useState<Set<string>>(loadSelection);
  const lastClicked = useRef<string | null>(null);
  const loading = useRef(new Set<string>());

  useEffect(() => {
    api.timeline().then(setMonths, (err) => setProblem(problemText(err instanceof ApiError ? err.code : 'failed')));
  }, []);

  useEffect(() => {
    localStorage.setItem(STORE, JSON.stringify([...selected]));
  }, [selected]);

  const loadMonth = useCallback((month: string) => {
    if (loading.current.has(month)) return;
    loading.current.add(month);
    api.timelineMonth(month).then(
      (list) => setPhotos((p) => ({ ...p, [month]: list })),
      () => loading.current.delete(month), // try again next time it scrolls into view
    );
  }, []);

  // Every loaded photo in screen order, for shift-click runs.
  const order = useMemo(
    () => (months ?? []).flatMap((m) => photos[m.month] ?? []).map((p) => p.id),
    [months, photos],
  );

  function toggle(id: string, e: MouseEvent) {
    // Read these now: the state update below runs later, after lastClicked has moved on.
    const anchor = lastClicked.current;
    const range = e.shiftKey;
    setSelected((prev) => {
      const next = new Set(prev);
      const from = anchor ? order.indexOf(anchor) : -1;
      const to = order.indexOf(id);
      if (range && from >= 0 && to >= 0) {
        const on = !prev.has(id);
        for (const x of order.slice(Math.min(from, to), Math.max(from, to) + 1)) {
          if (on) next.add(x); else next.delete(x);
        }
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    lastClicked.current = id;
  }

  function toggleDay(ids: string[]) {
    setSelected((prev) => {
      const next = new Set(prev);
      const all = ids.every((x) => prev.has(x));
      for (const x of ids) {
        if (all) next.delete(x); else next.add(x);
      }
      return next;
    });
  }

  if (problem) return <p className="problem">{problem}</p>;
  if (!months) return <div className="loading" />;
  if (!months.length) return <p className="empty">There are no photos in Immich yet.</p>;

  const count = selected.size;
  return (
    <div className="picker">
      {months.map((m) => (
        <Month key={m.month} month={m} photos={photos[m.month]} onVisible={loadMonth}
          selected={selected} onToggle={toggle} onToggleDay={toggleDay} />
      ))}
      <div className="action-bar">
        <span className="who">{count === 0 ? 'Select photos' : `${count} selected`}</span>
        {count > 0 && <button className="link" onClick={() => setSelected(new Set())}>Clear</button>}
        <span className="spacer" />
        {count > 0 && count < MIN_PHOTOS && <span className="muted">Pick at least {MIN_PHOTOS} photos</span>}
        <button className="btn primary" disabled={count < MIN_PHOTOS} onClick={() => onMake([...selected])}>
          Make book
        </button>
      </div>
    </div>
  );
}

function Month({ month, photos, onVisible, selected, onToggle, onToggleDay }: {
  month: TimelineMonth;
  photos: TimelinePhoto[] | undefined;
  onVisible: (month: string) => void;
  selected: Set<string>;
  onToggle: (id: string, e: MouseEvent) => void;
  onToggleDay: (ids: string[]) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(1000);

  useEffect(() => {
    const el = ref.current;
    if (!el || photos) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) onVisible(month.month);
    }, { rootMargin: '1200px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [photos, month.month, onVisible]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const days = useMemo(() => {
    const out: { day: string; items: TimelinePhoto[] }[] = [];
    for (const p of photos ?? []) {
      const last = out.at(-1);
      if (last?.day === p.day) last.items.push(p);
      else out.push({ day: p.day, items: [p] });
    }
    return out;
  }, [photos]);

  // Until the month loads, hold roughly its height so the scroll bar stays steady.
  const perRow = Math.max(1, Math.floor((width + GAP) / (TILE + GAP)));
  const guess = Math.ceil(month.count / perRow) * (TILE + GAP) + 40 * Math.min(month.count, 8);

  const d = new Date(month.month);
  const title = d.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (
    <section ref={ref} className="month">
      <h2>{title}</h2>
      {!photos ? (
        <div style={{ height: guess }} />
      ) : (
        days.map(({ day, items }) => {
          const ids = items.map((p) => p.id);
          const all = ids.every((x) => selected.has(x));
          return (
            <div className="day" key={day}>
              <button className={`day-head${all ? ' on' : ''}`} onClick={() => onToggleDay(ids)}>
                <span className="check" aria-hidden />
                {new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}
              </button>
              <div className="tiles">
                {items.map((p) => (
                  <button key={p.id} className={`tile${selected.has(p.id) ? ' on' : ''}`} onClick={(e) => onToggle(p.id, e)}
                    aria-pressed={selected.has(p.id)}>
                    <img src={thumbUrl(p.id)} alt="" loading="lazy" decoding="async" />
                    <span className="check" aria-hidden />
                  </button>
                ))}
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}
