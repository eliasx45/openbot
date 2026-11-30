import {
  COLLECTION_USER_OWNER,
  type CollectionCell,
  type CollectionDescription,
  type CollectionInfo,
  type CollectionRow,
  type CollectionViews,
} from "@openbot/contracts/collections";
import type { AgentProfile } from "@openbot/ui/data";
import { CollectionsView } from "@openbot/ui/features/collections/CollectionsView";
import type { CollectionLink } from "@openbot/ui/features/collections/collection-model";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, onSettled } from "solid-js";
import { useAgents } from "../agents/agents-context";
import { createCollectionViewTabs } from "../planner/collection-view-tabs";
import { UndoHistoryButton } from "../undo/UndoHistoryButton";
import { collectionOpenRequest } from "../undo/undo-open";
import { collectionsApi, onSharedTablesChanged, searchPlannerLinks } from "./collections-port";

const SELECTED_KEY = "openbot:fork-collections-table";
const POLL_MS = 1_000;
const VIEWS_SAVE_MS = 300;
const NOTE_SAVE_MS = 500;

interface PendingEdit {
  id: number;
  key: number;
  column: string;
  value: CollectionCell;
}

function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function storedSelection(): string | null {
  try {
    return window.localStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
}

function applyEdit(
  description: CollectionDescription | null,
  rows: CollectionRow[],
  edit: PendingEdit,
): CollectionRow[] {
  const index =
    description?.columns.filter((column) => !column.virtual).findIndex((column) => column.name === edit.column) ?? -1;
  if (index < 0) return rows;
  return rows.map((row) => {
    if (row.key !== edit.key) return row;
    const cells = [...row.cells];
    cells[index] = edit.value;
    return { key: row.key, cells };
  });
}

export function CollectionsPage() {
  const { agentList } = useAgents();
  return <CollectionsScreen agents={agentList()} />;
}

export function CollectionsScreen(props: { agents: readonly AgentProfile[] }) {
  const { t, errorMessage } = useText();
  const api = collectionsApi();
  const [tables, setTables] = createSignal<CollectionInfo[]>([]);
  let selectedName = storedSelection();
  const [selected, setSelectedSignal] = createSignal<string | null>(selectedName);
  const setSelected = (name: string | null) => {
    selectedName = name;
    setSelectedSignal(name);
  };
  const [description, setDescription] = createSignal<CollectionDescription | null>(null);
  const [rows, setRows] = createSignal<CollectionRow[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [entryKey, setEntryKey] = createSignal<number | null>(null);
  const [note, setNote] = createSignal<string | null>(null);
  const [today, setToday] = createSignal(localToday());

  let pending: PendingEdit[] = [];
  let editId = 0;
  let pendingViews: CollectionViews | null = null;
  let viewsTimer: number | undefined;
  let noteTimer: number | undefined;
  let noteTarget: { table: string; key: number; body: string } | null = null;
  let lastVersion = -1;
  let loadingRows = false;
  let loadAgain = false;
  let disposed = false;

  const fail = (caught: unknown) => setError(errorMessage(caught, t("app.collections.saveFailed")));

  const loadList = async () => {
    try {
      const next = await api.list();
      if (disposed) return;
      setTables(next);
      const current = selectedName;
      if (!current || !next.some((table) => table.name.toLowerCase() === current.toLowerCase())) {
        const first = next[0]?.name ?? null;
        setSelected(first);
        if (first !== current) void loadSelected();
      }
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, t("app.collections.loadFailed")));
    } finally {
      setLoading(false);
    }
  };

  const loadSelected = async (): Promise<void> => {
    if (loadingRows) {
      loadAgain = true;
      return;
    }
    loadingRows = true;
    try {
      do {
        loadAgain = false;
        const name = selectedName;
        if (!name) {
          setDescription(null);
          setRows([]);
          continue;
        }
        const [nextDescription, page] = await Promise.all([api.describe({ table: name }), api.rows({ table: name })]);
        if (disposed || selectedName !== name) continue;
        lastVersion = page.dataVersion;
        const views = pendingViews;
        setDescription(views ? { ...nextDescription, views } : nextDescription);
        setRows(pending.reduce((current, edit) => applyEdit(nextDescription, current, edit), page.rows));
        setError(null);
      } while (loadAgain && !disposed);
    } catch (caught) {
      setError(errorMessage(caught, t("app.collections.loadFailed")));
    } finally {
      loadingRows = false;
    }
  };

  const refreshAll = () => {
    void loadList();
    void loadSelected();
  };

  const flushNote = () => {
    if (noteTimer !== undefined) window.clearTimeout(noteTimer);
    noteTimer = undefined;
    const target = noteTarget;
    noteTarget = null;
    if (target) void api.setEntryNote(target).catch(fail);
  };

  const flushViews = () => {
    if (viewsTimer !== undefined) window.clearTimeout(viewsTimer);
    viewsTimer = undefined;
    const views = pendingViews;
    const table = description()?.name;
    if (!views || !table) return;
    void api
      .setViews({ table, views })
      .catch(fail)
      .finally(() => {
        if (pendingViews === views) pendingViews = null;
      });
  };

  const dropPendingViews = () => {
    if (viewsTimer !== undefined) window.clearTimeout(viewsTimer);
    viewsTimer = undefined;
    pendingViews = null;
  };
  const applyViews = (views: CollectionViews) => {
    const current = description();
    if (!current) return;
    pendingViews = views;
    setDescription({ ...current, views });
    if (viewsTimer !== undefined) window.clearTimeout(viewsTimer);
    viewsTimer = window.setTimeout(flushViews, VIEWS_SAVE_MS);
  };
  // Fork (docs/fork/FEATURES.md, WP-VIEWS): saved-view tabs per table: each keeps a copy of the table's view
  // settings (layout, filters, grouping, sort, hidden columns); choosing a tab applies it.
  const viewTabs = createCollectionViewTabs({
    table: () => description()?.name ?? null,
    views: () => description()?.views ?? null,
    apply: applyViews,
  });

  const openEntry = (key: number | null) => {
    flushNote();
    setEntryKey(key);
    setNote(null);
    const table = description()?.name;
    if (key === null || !table) return;
    void api
      .entryNote({ table, key })
      .then((entry) => {
        if (entryKey() === key) setNote(entry.body);
      })
      .catch(() => setNote(""));
  };

  const select = (name: string) => {
    if (name === selectedName) return;
    flushNote();
    flushViews();
    setEntryKey(null);
    setSelected(name);
    try {
      window.localStorage.setItem(SELECTED_KEY, name);
    } catch {}
    setDescription(null);
    setRows([]);
    void loadSelected();
  };

  const relationCache = new Map<string, CollectionLink[]>();
  const relationLinks = async (table: string): Promise<CollectionLink[]> => {
    const cached = relationCache.get(table.toLowerCase());
    if (cached) return cached;
    const [related, page] = await Promise.all([api.describe({ table }), api.rows({ table })]);
    const stored = related.columns.filter((column) => !column.virtual);
    const titleIndex = stored.findIndex((column) => column.name === related.titleColumn);
    const links = page.rows.map((row) => ({
      id: String(row.key),
      title: titleIndex >= 0 && row.cells[titleIndex] !== null ? String(row.cells[titleIndex]) : null,
    }));
    relationCache.set(table.toLowerCase(), links);
    return links;
  };

  // Fork (WP-UNDO): "Open" on an undo toast or History row selects the collection.
  createEffect(
    () => collectionOpenRequest(),
    (request) => {
      if (request) select(request.table);
    },
  );

  onSettled(() => {
    refreshAll();
    const stopEvents = onSharedTablesChanged((event) => {
      relationCache.clear();
      void loadList();
      const name = selectedName?.toLowerCase();
      if (!name || event.tables === null || event.tables.some((table) => table.toLowerCase() === name))
        void loadSelected();
    });
    const poll = window.setInterval(() => {
      if (document.visibilityState !== "visible" || loadingRows) return;
      const day = localToday();
      if (day !== today()) setToday(day);
      void api
        .version()
        .then((version) => {
          if (lastVersion >= 0 && version !== lastVersion && !loadingRows && pending.length === 0) refreshAll();
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      disposed = true;
      stopEvents();
      window.clearInterval(poll);
      flushNote();
      flushViews();
    };
  });

  const ownerName = (owner: string | null) => {
    if (owner === null) return t("app.collections.owner.outside");
    if (owner === COLLECTION_USER_OWNER) return t("app.collections.owner.you");
    const agent = props.agents.find((entry) => entry.id === owner);
    return agent ? t("app.collections.owner.agent", { name: agent.name }) : t("app.collections.owner.removed");
  };

  return (
    <div class="collections-page-frame">
      <PageHeader title={t("app.rail.collections")}>
        <UndoHistoryButton agents={props.agents} />
      </PageHeader>
      <CollectionsView
        viewTabs={viewTabs.element()}
        tables={tables()}
        ownerName={ownerName}
        agentName={(owner) =>
          owner === null || owner === COLLECTION_USER_OWNER
            ? null
            : (props.agents.find((entry) => entry.id === owner)?.name ?? owner)
        }
        selected={selected()}
        description={description()}
        rows={rows()}
        loading={loading()}
        error={error()}
        today={today()}
        entryKey={entryKey()}
        note={note()}
        links={{
          search: (type, column, text) => {
            if (type !== "relation") return searchPlannerLinks(type, text);
            const target = column.meta.relationTable;
            if (!target) return Promise.resolve([]);
            const needle = text.trim().toLowerCase();
            return relationLinks(target).then((links) =>
              links.filter((link) => (link.title ?? link.id).toLowerCase().includes(needle)).slice(0, 50),
            );
          },
        }}
        actions={{
          select,
          create: async (name, template) => {
            const created = await api.create({ name, template });
            await loadList();
            select(created.name);
          },
          removeTable: async (name) => {
            try {
              await api.removeTable({ table: name });
              setEntryKey(null);
              await loadList();
            } catch (caught) {
              fail(caught);
            }
          },
          update: (key, column, value) => {
            const table = description()?.name;
            if (!table) return;
            const edit: PendingEdit = { id: ++editId, key, column, value };
            pending = [...pending, edit];
            setRows((current) => applyEdit(description(), current, edit));
            void api
              .update({ table, key, column, value })
              .catch((caught) => {
                fail(caught);
              })
              .finally(() => {
                pending = pending.filter((entry) => entry.id !== edit.id);
                void loadSelected();
              });
          },
          insert: async (values) => {
            const table = description()?.name;
            if (!table) return null;
            try {
              const result = await api.insert({ table, values });
              await loadSelected();
              return result.key;
            } catch (caught) {
              fail(caught);
              return null;
            }
          },
          remove: (keys) => {
            const table = description()?.name;
            if (!table) return;
            const gone = new Set(keys);
            setRows((current) => current.filter((row) => !gone.has(row.key)));
            void api
              .remove({ table, keys })
              .catch(fail)
              .finally(() => void loadSelected());
          },
          setViews: applyViews,
          setColumnMeta: async (column, meta) => {
            const table = description()?.name;
            if (!table) return;
            const next = await api.setColumnMeta({ table, column, meta });
            if (selectedName === next.name) setDescription(pendingViews ? { ...next, views: pendingViews } : next);
          },
          renameColumn: async (column, to) => {
            const table = description()?.name;
            if (!table) return;
            dropPendingViews();
            const next = await api.renameColumn({ table, column, to });
            if (selectedName === next.name) setDescription(pendingViews ? { ...next, views: pendingViews } : next);
            await loadSelected();
          },
          deleteColumn: async (column) => {
            const table = description()?.name;
            if (!table) return;
            dropPendingViews();
            await api.deleteColumn({ table, column });
            await loadSelected();
          },
          addColumn: async (name, meta) => {
            const table = description()?.name;
            if (!table) return;
            await api.addColumn({ table, name, meta });
            await loadSelected();
          },
          openEntry,
          setNote: (body) => {
            const table = description()?.name;
            const key = entryKey();
            if (!table || key === null) return;
            setNote(body);
            noteTarget = { table, key, body };
            if (noteTimer !== undefined) window.clearTimeout(noteTimer);
            noteTimer = window.setTimeout(flushNote, NOTE_SAVE_MS);
          },
        }}
      />
    </div>
  );
}
