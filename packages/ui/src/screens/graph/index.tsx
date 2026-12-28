/**
 * Structure (`route: "structure"`): the whole harness from its config as
 * one graph in the Obsidian look, folded into groups so that a large harness
 * stays readable. At first the graph shows the vendors and their kinds
 * (agents, skills, documents, ...); a double click on a group, or its arrow
 * in the outline, opens it into its folders and components, and the links of
 * everything inside a closed group add up into one line. The links: what an
 * agent loads at start, may invoke or delegate to, what a plugin contains,
 * which file points at which. Their colour tells how certain they are: used
 * in the imported sessions, loaded at start, named in a file, or only possible. Where the
 * tokens go is the Usage map.
 *
 * The canvas is for the eye; the outline, the details and the Table view
 * carry the same facts for the keyboard and screen readers.
 */
import type {
  AskedLink,
  GraphLayout,
  LayoutParams,
  StructureItem,
  StructureLink,
  StructureLinkType,
  StructureResult,
} from "@daedalyze/server/protocol";
import { visible } from "@daedalyze/server/visible";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type KeyboardEvent as KeyPress,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRpc, useTransport } from "../../api.ts";
import { formatNumber, plural, shortTokens } from "../../format.ts";
import { agentLabel, kindLabel, nodeDisplayName, vendorLabel } from "../../labels.ts";
import { isTyping } from "../../shell/AgentRail.tsx";
import { keepReason, useDelete } from "../../shell/deleteState.ts";
import { dialogOpen } from "../../shell/dialogs.ts";
import { Hold } from "../../shell/HandOffDialog.tsx";
import { type HandOffStart, useHandOff } from "../../shell/handOffState.ts";
import { useNew } from "../../shell/newState.ts";
import { type Place as AppPlace, useUi } from "../../store.ts";
import {
  Button,
  Chip,
  EmptyState,
  ErrorView,
  Icon,
  KindIcon,
  Loading,
  OriginTag,
  Segmented,
  SourceLink,
  Term,
} from "../../ui/index.ts";
import { MiddleCut } from "../../ui/MiddleCut.tsx";
import { LinkButton, PlaceLink } from "../../ui/PlaceLink.tsx";
import { LevelTag } from "../../ui/primitives.tsx";
import { useViewChoice, useViewSet } from "../../view.ts";
import { handsFrom, linkStart, refusal, whyNoHandOff } from "./connect.ts";
import {
  type Aim,
  type DrawNode,
  GraphCanvas,
  type Halo,
  type Landing,
  strandText,
} from "./GraphCanvas.tsx";
import {
  ancestors,
  buildTree,
  CROWD,
  endKey,
  frontier,
  type GKey,
  type Group,
  type GroupKey,
  groupLabel,
  initialExpansion,
  isGroup,
  type Leaf,
  type LeafKey,
  matching,
  shownLinks,
  type Tree,
  type UseStatus,
} from "./hierarchy.ts";
import { changesOf, type Place, placesOf, useLayout } from "./layoutState.ts";
import {
  LINK_META,
  LINK_ORDER,
  RELATION_TOKEN,
  RELATIONS,
  type Relation,
  relationOf,
  relationOfType,
} from "./links.ts";
import { ADDED, type AddKind, addText, Shelf } from "./Shelf.tsx";
import "./graph.css";

type View = "graph" | "table";

const LAYERS = ["managed", "user", "project", "local", "plugin"] as const;

const LOAD_TEXT: Record<string, string> = {
  always: "always in context",
  conditional: "on file access",
  "on-invoke": "on invoke",
  instructed: "when an instruction points to it",
  never: "not in context",
};

const STATUS_TEXT: Record<UseStatus, (leaf: Leaf) => string> = {
  used: (l) =>
    `used ${l.item?.usage?.partial ? "at least " : ""}${plural(l.uses, "time")} in ${plural(l.item?.usage?.sessions ?? 0, "session")}`,
  dead: () => "dead weight: loaded at start, never used in the imported sessions",
  never: () => "never used in the imported sessions",
  hidden: () => "the logs cannot show its use",
  nosessions: () => "no session of its vendor imported",
};

/** What a group is: many vendors have one called Documents. */
const levelText = (g: Group): string =>
  g.level === "vendor"
    ? "Vendor"
    : `${g.level === "kind" ? "Group" : "Folder"} of ${vendorLabel(g.vendor)}`;

/** The page of a component or an agent; an agent that the config lacks is known from the sessions. */
function pageOf({ agent, item }: Leaf): AppPlace {
  if (agent && !agent.ghost)
    return { route: "context", context: { vendor: agent.vendor, agent: agent.agent } };
  return item ? { route: "item", nodeId: item.nodeId } : { route: "sessions" };
}

const itemName = (i: StructureItem): string =>
  nodeDisplayName({
    kind: i.kind,
    name: i.name,
    ...(i.event ? { rawEvent: i.event } : {}),
    ...(i.matcher ? { matcher: i.matcher } : {}),
  });

/** What a node of the tree is called. */
function nameOf(tree: Tree, key: GKey): string {
  if (isGroup(key)) {
    const g = tree.groups.get(key);
    return g ? groupLabel(g) : key;
  }
  return tree.leaves.get(key)?.name ?? key.slice(2);
}

/** The tree of the config: without the agents that only ran in the logs. */
function treeOf(s: StructureResult, layers: ReadonlySet<string>): Tree {
  const items = layers.size > 0 ? s.items.filter((i) => layers.has(i.layer)) : s.items;
  const agents = s.agents.filter((a) => !a.ghost);
  return buildTree({ ...s, items, agents }, itemName, (a) => agentLabel(a.agent));
}

/** The leaf of a component of the config. */
const leafOf = (tree: Tree, nodeId: string): LeafKey | undefined =>
  [...tree.leaves.values()].find((l) => (l.agent?.nodeId ?? l.item?.nodeId) === nodeId)?.key;

/** Every node under a group, at any depth. */
function descendants(tree: Tree, key: GroupKey): GKey[] {
  const out: GKey[] = [];
  const walk = (k: GKey) => {
    out.push(k);
    if (isGroup(k)) for (const c of tree.groups.get(k)?.children ?? []) walk(c);
  };
  for (const c of tree.groups.get(key)?.children ?? []) walk(c);
  return out;
}

/** The links shown at one leaf. */
function leafLinks(
  tree: Tree,
  key: LeafKey,
  hidden: ReadonlySet<StructureLinkType>,
): StructureLink[] {
  return tree.links.filter((l) => {
    if (!relationOf(l, hidden)) return false;
    const a = endKey(l.from);
    const b = endKey(l.to);
    return (a === key || b === key) && tree.leaves.has(a) && tree.leaves.has(b);
  });
}

/** The component of a leaf, as the dialog that deletes it takes it. */
function deletedAs(leaf: Leaf | undefined) {
  const id = leaf?.agent?.nodeId ?? leaf?.item?.nodeId;
  if (!leaf || !id || leaf.agent?.ghost) return undefined;
  return { id, kind: leaf.kind, name: leaf.name, vendor: leaf.vendor, file: leaf.file };
}

const EMPTY = new Set<GroupKey>();

export function GraphScreen() {
  const ui = useUi.getState;
  const query = useRpc("structure/get");
  const [view, setView] = useViewChoice<View>("view", "graph", ["graph", "table"]);
  const [layers, setLayers] = useViewSet("layers");
  const [hidden, setHidden] = useViewSet<StructureLinkType>("hide");
  const expanded = useLayout((s) => s.expanded);
  const selected = useLayout((s) => s.selected);
  const setExpanded = (expanded: ReadonlySet<GroupKey> | undefined) =>
    useLayout.setState({ expanded });
  const setSelected = (selected: GKey | undefined) => useLayout.setState({ selected });
  const [fit, setFit] = useState(0);
  const [zoom, setZoom] = useState<{ by: number }>();
  /** What was just opened, closed or picked beside the graph: the view shows it. */
  const [aim, setAim] = useState<Aim>();
  /** A component just created: shown as soon as the graph has it. */
  const [made, setMade] = useState<{ id: string; at?: Place }>();
  /** Why the last link that was drawn led nowhere. */
  const [refused, setRefused] = useState<string>();
  /** A tile of the shelf is being dragged: whether it is over the graph, and over whose part of it. */
  const [landing, setLanding] = useState<Landing>();
  const creates = useRpc("initialize").data?.creates;

  const tree = useMemo(
    () => (query.data ? treeOf(query.data, layers) : undefined),
    [query.data, layers],
  );
  // Until the user opens or closes a group, the first expansion of the tree.
  const open = useMemo(() => expanded ?? (tree ? initialExpansion(tree) : EMPTY), [expanded, tree]);
  const shown = useMemo(() => (tree ? frontier(tree, open) : []), [tree, open]);
  const links = useMemo(() => (tree ? shownLinks(tree, shown, hidden) : []), [tree, shown, hidden]);
  const present = useMemo(() => {
    const s = query.data;
    return {
      layers: LAYERS.filter((l) => s?.items.some((i) => i.layer === l)),
      links: LINK_ORDER.filter((t) =>
        s?.links.some((l) => (t === "used" ? !!l.uses : l.type === t)),
      ),
      assumed: s?.links.some((l) => l.origin === "unknown" && relationOf(l, new Set())) ?? false,
      sessions: Object.values(s?.sessions ?? {}).some((n) => n > 0),
      kinds: [...new Set(tree ? [...tree.leaves.values()].map((l) => l.kind) : [])],
    };
  }, [query.data, tree]);
  const draw = useMemo(() => (tree ? drawNodes(tree, shown) : []), [tree, shown]);
  const halos = useMemo(() => (tree ? haloList(tree, shown) : []), [tree, shown]);
  const filter = useLayout((s) => s.filter);
  const found = useMemo(
    () => (tree && filter.trim() ? matching(tree, filter) : undefined),
    [tree, filter],
  );
  // On the graph also the closed groups with such components inside.
  const lit = useMemo(() => {
    if (!tree || !found) return undefined;
    const around = new Set<GKey>(found.flatMap((key) => [key, ...ancestors(tree, key)]));
    return new Set(shown.filter((key) => around.has(key)));
  }, [tree, found, shown]);
  const origin = useCallback(
    (key: GKey) =>
      tree
        ? {
            inside: isGroup(key) ? descendants(tree, key) : [],
            near: ancestors(tree, key).reverse(),
          }
        : { inside: [], near: [] },
    [tree],
  );

  const saved = query.data?.layout;
  const moved = useLayout((s) => s.moved);
  const local = useLayout((s) => s.local);
  const places = useMemo(() => placesOf(saved, local, moved), [saved, local, moved]);
  const { move } = useLayout.getState();
  /** What Reset let go; a node moved since makes a layout of its own. */
  const [undo, setUndo] = useState<{
    moved: typeof moved;
    local: typeof local;
    expanded: typeof expanded;
  }>();
  const placed = places.size > 0;
  useEffect(() => {
    if (placed) setUndo(undefined);
  }, [placed]);

  // A selection the filters removed is let go.
  const current =
    selected && tree && (isGroup(selected) ? tree.groups.has(selected) : tree.leaves.has(selected))
      ? selected
      : undefined;

  /** Brings what is shown of a node or group into view, once `expanded` are open. */
  const show = (key: GKey, expanded: ReadonlySet<GroupKey>) => {
    if (!tree) return;
    setAim({
      keys: frontier(tree, expanded).filter(
        (k) => k === key || (isGroup(key) && ancestors(tree, k).includes(key)),
      ),
    });
  };
  const setOpen = (key: GroupKey, on: boolean) => {
    if (!tree) return;
    const next = new Set(open);
    if (on) next.add(key);
    else {
      next.delete(key);
      // The selection inside a closing group moves to the group.
      if (current && ancestors(tree, current).includes(key)) setSelected(key);
    }
    setExpanded(next);
    show(key, next);
  };
  const reveal = (key: GKey) => {
    if (!tree) return;
    const next = new Set(open);
    for (const a of ancestors(tree, key)) next.add(a);
    setExpanded(next);
    setSelected(key);
    show(key, next);
  };
  const wanted = useLayout((s) => s.wanted);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the graph is there
  useEffect(() => {
    if (!wanted || !tree) return;
    useLayout.setState({ wanted: undefined, filter: "" });
    const key = leafOf(tree, wanted);
    if (key) reveal(key);
  }, [wanted, tree]);
  const isThere = made && tree ? leafOf(tree, made.id) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the graph has it
  useEffect(() => {
    if (!isThere) return;
    // Where the button was dropped.
    if (made?.at) move(isThere, made.at);
    setMade(undefined);
    reveal(isThere);
  }, [isThere]);
  const add = (kind: AddKind, vendor?: string, at?: Place) =>
    useNew.getState().open({
      kind,
      ...(vendor ? { vendors: [vendor] } : {}),
      onMade: (id) => setMade({ id, ...(at ? { at } : {}) }),
    });
  const takes = (kind: AddKind): string[] =>
    kind === "instruction" ? [] : (creates?.map((c) => c.vendor) ?? []);
  /**
   * The place under a dragged tile, and the vendor whose area or node is there. An instruction
   * is for whoever reads its path, so a drop says nothing about its vendor.
   */
  const ground = (kind: AddKind, at: Place) => {
    const spot = useLayout.getState().groundAt?.(at);
    if (!spot || !tree) return undefined;
    const { under, x, y } = spot;
    const vendor =
      under && (isGroup(under) ? tree.groups.get(under)?.vendor : tree.leaves.get(under)?.vendor);
    return {
      at: { x: Math.round(x), y: Math.round(y) },
      ...(vendor && takes(kind).includes(vendor) ? { vendor } : {}),
    };
  };
  const drag = (kind: AddKind, at: Place | undefined) => {
    const spot = at && ground(kind, at);
    const next: Landing | undefined = at && {
      over: spot !== undefined,
      vendors: takes(kind),
      ...(spot?.vendor ? { vendor: spot.vendor } : {}),
    };
    // Most moves of the pointer change nothing in what is lit.
    setLanding((was) =>
      was && next && was.over === next.over && was.vendor === next.vendor ? was : next,
    );
  };
  const connect = (from: GKey, to: GKey) => {
    if (!tree) return;
    const start = linkStart(tree, from, to);
    setRefused(
      start
        ? undefined
        : `No link from ${nameOf(tree, from)} to ${nameOf(tree, to)}: ${refusal(tree, from, to)}`,
    );
    if (start) useHandOff.getState().open(start);
  };
  const leafAt = (key: GKey | undefined) =>
    key === undefined || isGroup(key) ? undefined : tree?.leaves.get(key);
  const canDelete = (key: GKey | undefined): boolean => {
    const at = deletedAs(leafAt(key));
    return !!at && !!creates && keepReason(at, creates) === undefined;
  };
  const remove = (key: GKey | undefined) => {
    const at = canDelete(key) && deletedAs(leafAt(key));
    if (!at) return;
    useDelete.getState().open({
      ...at,
      onDeleted: (ids) => {
        const keys = ids.flatMap((id) => (tree && leafOf(tree, id)) ?? []);
        useLayout.getState().forget(keys);
      },
    });
  };
  const outline = useRef<HTMLElement>(null);
  /** Lets go of the selection. The focus, which may be in the details, goes to its row. */
  const letGo = () => {
    const row = outline.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    setSelected(undefined);
    if (!outline.current?.contains(document.activeElement)) row?.focus({ preventScroll: true });
  };
  // On the window: a click on the graph leaves the focus nowhere.
  const onEscape = useRef<() => void>(undefined);
  const drawer = useUi((s) => s.queueOpen || s.railOpen);
  onEscape.current = view === "graph" && current && !landing && !drawer ? letGo : undefined;
  const onZoomKey = useRef<(key: string) => boolean>(undefined);
  const single = useUi((s) => s.shortcuts);
  onZoomKey.current =
    view === "graph" && single
      ? (key) => {
          if (key === "0") setFit((f) => f + 1);
          else if (key === "+" || key === "=") setZoom({ by: ZOOM_STEP });
          else if (key === "-") setZoom({ by: 1 / ZOOM_STEP });
          else return false;
          return true;
        }
      : undefined;
  const onDeleteKey = useRef<() => void>(undefined);
  onDeleteKey.current = view === "graph" && canDelete(current) ? () => remove(current) : undefined;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!onEscape.current || e.defaultPrevented || isTyping(e.target) || dialogOpen()) return;
        e.preventDefault();
        onEscape.current();
        return;
      }
      if (
        !(e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) &&
        !(isTyping(e.target) || dialogOpen()) &&
        onZoomKey.current?.(e.key)
      ) {
        e.preventDefault();
        return;
      }
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || e.defaultPrevented)
        return;
      if (!onDeleteKey.current || isTyping(e.target) || dialogOpen()) return;
      e.preventDefault();
      onDeleteKey.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const openPage = (leaf: Leaf) => ui().navigate(pageOf(leaf));
  const toggle = <T,>(set: ReadonlySet<T>, value: T): ReadonlySet<T> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  const header = (
    <header className="dz-hero">
      <div className="min-w-0">
        <div className="dz-eyebrow">Harness</div>
        <h1 tabIndex={-1}>Structure</h1>
        <div className="dz-meta max-w-[110ch]">
          What your agents load, what they may use, and who hands work to whom.
        </div>
      </div>
      <div className="dz-gswitches">
        <Segmented<View>
          label="View"
          value={view}
          options={[
            { value: "graph", label: "Graph" },
            { value: "table", label: "Table" },
          ]}
          onChange={setView}
        />
      </div>
    </header>
  );
  const shelf = (
    <Shelf
      draggable={view === "graph"}
      over={(kind, at) => {
        const spot = ground(kind, at);
        return spot && `${addText(kind)}${spot.vendor ? ` for ${vendorLabel(spot.vendor)}` : ""}`;
      }}
      onDrag={drag}
      onAdd={(kind) => add(kind)}
      onDrop={(kind, at) => {
        const spot = ground(kind, at);
        if (spot) add(kind, spot.vendor, spot.at);
      }}
    />
  );

  if (query.error) {
    return (
      <Page>
        {header}
        <ErrorView error={query.error} retry={() => void query.refetch()} />
      </Page>
    );
  }
  if (query.isPending || !query.data || !tree) {
    return (
      <Page>
        {header}
        <Loading what="the graph" />
      </Page>
    );
  }
  if (query.data.items.length === 0 && query.data.agents.length === 0) {
    return (
      <Page>
        {header}
        <EmptyState
          icon="structure"
          title="Nothing here yet"
          hint="Start with one file that tells the agents about this repository, or with a ready team of agents. You see every file before it is written."
          actions={
            <>
              <Button
                onClick={() => useNew.getState().open({ kind: "instruction", name: "CLAUDE.md" })}
              >
                Create CLAUDE.md
              </Button>
              <Button kind="secondary" onClick={() => useNew.getState().open({ kind: "workflow" })}>
                Start from a workflow
              </Button>
              <Button kind="secondary" onClick={() => useNew.getState().open()}>
                Something else…
              </Button>
            </>
          }
        />
      </Page>
    );
  }

  return (
    <Page>
      {header}
      <div className="dz-mfilters">
        {present.layers.length > 1 && (
          <fieldset className="dz-mkinds" aria-label="Layers">
            <span className="dz-gfl">Layers</span>
            {present.layers.map((l) => (
              <Chip key={l} pressed={layers.has(l)} onClick={() => setLayers(toggle(layers, l))}>
                {l}
              </Chip>
            ))}
          </fieldset>
        )}
        {present.links.length > 0 && (
          <fieldset className="dz-glinks" aria-label="Links shown">
            <span className="dz-gfl">Links</span>
            {[...RELATIONS].reverse().map((r) => {
              const types = present.links.filter((t) => relationOfType(t) === r);
              return types.length === 0 ? null : (
                <span key={r} className="dz-glgroup">
                  {types.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className="dz-glink"
                      aria-pressed={!hidden.has(t)}
                      onClick={() => setHidden(toggle(hidden, t))}
                      title={`${hidden.has(t) ? "Show" : "Hide"}: ${TYPE_HINT[t] ?? RELATION_HINT[r]}`}
                    >
                      <Stroke relation={r} type={t} />
                      {LINK_META[t].label}
                    </button>
                  ))}
                </span>
              );
            })}
          </fieldset>
        )}
        {view === "graph" && (
          <span className="dz-gactions">
            <Button
              kind="secondary"
              size="sm"
              onClick={() => {
                setExpanded(new Set(tree.roots.length === 1 ? tree.roots : []));
                // Only the vendors are left: anything else would dim them all.
                if (current && !tree.roots.some((r) => r === current)) setSelected(undefined);
                setFit((f) => f + 1);
              }}
            >
              Collapse all
            </Button>
            <Button
              kind="secondary"
              size="sm"
              title="Every group and node as the graph lays them out by itself"
              onClick={() => {
                if (places.size > 0 || expanded) setUndo({ moved, local, expanded });
                setExpanded(undefined);
                useLayout.getState().release([...places.keys()], saved);
                setFit((f) => f + 1);
              }}
            >
              Reset
            </Button>
            {undo && (
              <Button
                kind="text"
                size="sm"
                title="Opens what was open, and puts the nodes back where you had moved them"
                onClick={() => {
                  useLayout.setState({ moved: undo.moved, local: undo.local });
                  setExpanded(undo.expanded);
                  setUndo(undefined);
                }}
              >
                Undo the reset
              </Button>
            )}
            <SaveLayout saved={saved} problem={query.data.layoutProblem} />
            <output className="dz-gsaid">{refused}</output>
          </span>
        )}
        <span className="dz-mcount" role="status">
          {view === "graph"
            ? `${plural(tree.leaves.size, "item")} as ${plural(shown.length, "node")} · ${plural(links.length, "link")}`
            : `${plural(tree.leaves.size, "item")}${found ? `, ${formatNumber(found.length)} found` : ""}`}
        </span>
      </div>
      {tree.leaves.size === 0 ? (
        <EmptyState
          icon="structure"
          title="Nothing in these layers"
          hint="Pick other layers."
          actions={
            <Button kind="secondary" onClick={() => setLayers(new Set())}>
              Show everything
            </Button>
          }
        />
      ) : view === "graph" ? (
        <div className="dz-gbody" data-open={current ? "" : undefined}>
          <div className="dz-gside">
            {shelf}
            <Outline
              nav={outline}
              tree={tree}
              filter={filter}
              found={found}
              onFind={reveal}
              onLetGo={letGo}
              open={open}
              selected={current}
              onToggle={(key) => setOpen(key, !open.has(key))}
              onSelect={(key) => {
                setSelected(key === current ? undefined : key);
                if (key !== current) show(key, open);
              }}
            />
          </div>
          <div className="dz-gstage">
            <GraphCanvas
              nodes={draw}
              links={links}
              halos={halos}
              selected={current}
              origin={origin}
              onSelect={(key) => {
                setSelected(key);
                setRefused(undefined);
              }}
              onOpen={(key) => {
                if (isGroup(key)) setOpen(key, true);
                else {
                  const leaf = tree.leaves.get(key);
                  if (leaf) openPage(leaf);
                }
              }}
              onGo={reveal}
              onClose={(key) => setOpen(key, false)}
              places={places}
              onMove={move}
              linksFrom={(key) => !isGroup(key) && handsFrom(tree.leaves.get(key)) !== undefined}
              refuses={(from, to) => refusal(tree, from, to)}
              onConnect={connect}
              onDraw={() => setRefused(undefined)}
              deletes={canDelete}
              onDelete={remove}
              found={lit}
              fit={fit}
              zoom={zoom}
              aim={aim}
              landing={landing}
              source={query.data}
            />
            <Zoom onStep={(by) => setZoom({ by })} onFit={() => setFit((f) => f + 1)} />
          </div>
          {current && (
            <Details
              tree={tree}
              nodeKey={current}
              hidden={hidden}
              open={open}
              links={links}
              place={places.get(current)}
              onMove={(to) =>
                to ? move(current, to) : useLayout.getState().release([current], saved)
              }
              onOpen={setOpen}
              onReveal={reveal}
              onAdd={add}
              onDelete={() => remove(current)}
              onClose={letGo}
            />
          )}
        </div>
      ) : (
        <>
          {shelf}
          <GraphTable tree={tree} hidden={hidden} filter={filter} found={found} />
        </>
      )}
      <Legend
        kinds={present.kinds}
        asked={present.links.includes("asks")}
        assumed={present.assumed}
        sessions={present.sessions}
      />
    </Page>
  );
}

const RELATION_HINT: Record<Relation, string> = {
  used: "links the imported sessions went along",
  set: "what the config puts into the context at start",
  names: "a file names, contains or covers another; that alone loads nothing",
  asked: "links a text asks for; the model can leave them out",
  can: "links the model may choose, not used so far",
};

/** What tells the three kinds of a choice of the model apart. */
const TYPE_HINT: Partial<Record<StructureLinkType, string>> = {
  canInvoke: "skills and commands the model may start in its own context",
  canDelegate: "subagents the model may hand work to; they have a context of their own",
  canUse: "MCP servers whose tools the model may call",
};

/** The stroke of a relation, as on the canvas. */
function Stroke({ relation, type }: { relation: Relation; type?: StructureLinkType }) {
  const color = `var(${RELATION_TOKEN[relation]})`;
  return (
    <svg className="dz-gstroke" width="26" height="10" viewBox="0 0 26 10" aria-hidden="true">
      <path
        d={relation === "names" ? "M1 5H24.5" : "M1 5H18"}
        stroke={color}
        strokeWidth={relation === "used" ? 2 : relation === "set" ? 1.9 : 1.4}
        strokeDasharray={
          type === "canDelegate"
            ? "6 3 0.1 3"
            : relation === "can"
              ? "3.5 4"
              : relation === "asked"
                ? "7 3"
                : undefined
        }
        strokeLinecap="round"
      />
      {relation === "names" ? (
        <path
          d="M18.5 1.6L24.5 5L18.5 8.4"
          fill="none"
          stroke={color}
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path d="M25 5L16.5 1.6L18.8 5L16.5 8.4Z" fill={color} />
      )}
    </svg>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="dz-page">
      <div className="dz-stage">{children}</div>
    </div>
  );
}

// ---------- what the canvas draws ----------

function drawNodes(tree: Tree, shown: readonly GKey[]): DrawNode[] {
  const degree = new Map<string, number>();
  for (const l of tree.links) {
    for (const end of [endKey(l.from), endKey(l.to)]) degree.set(end, (degree.get(end) ?? 0) + 1);
  }
  const beside = new Map<GroupKey | undefined, number>();
  for (const key of shown) {
    if (isGroup(key)) continue;
    const group = ancestors(tree, key).at(-1);
    beside.set(group, (beside.get(group) ?? 0) + 1);
  }
  return shown.map((key): DrawNode => {
    const around = ancestors(tree, key).reverse();
    const cluster = around.length
      ? { cluster: around[0] as GroupKey, ...(around.length > 1 ? { outer: around.slice(1) } : {}) }
      : {};
    if (isGroup(key)) {
      const g = tree.groups.get(key) as Group;
      return {
        key,
        label: groupLabel(g),
        kind: g.kind ?? "vendor",
        r: Math.min(20 + Math.sqrt(g.leaves) * 1.8, 46),
        group: true,
        count: g.leaves,
        ...cluster,
      };
    }
    const l = tree.leaves.get(key) as Leaf;
    const main = !!l.agent && l.agent.agent === null && !l.agent.ghost;
    const row = around[0] && (beside.get(around[0]) ?? 0) > CROWD;
    // The lines of a list are narrow.
    const r = (11 + Math.min(Math.sqrt(degree.get(key) ?? 0) * 2, 9)) * (row ? 0.65 : 1);
    return {
      key,
      label: l.name,
      kind: l.kind,
      r: main ? r + 5 : r,
      group: false,
      ...cluster,
      ...(main ? { main: true } : {}),
      ...(row ? { row } : {}),
    };
  });
}

/** One halo per open group around its shown members. */
function haloList(tree: Tree, shown: readonly GKey[]): Halo[] {
  const members = new Map<GroupKey, GKey[]>();
  for (const key of shown) {
    for (const g of ancestors(tree, key)) {
      const list = members.get(g);
      if (list) list.push(key);
      else members.set(g, [key]);
    }
  }
  const out: Halo[] = [];
  for (const [key, list] of members) {
    const g = tree.groups.get(key);
    // One vendor: its halo would only frame the whole graph.
    if (!g || list.length < 2 || (g.level === "vendor" && tree.roots.length === 1)) continue;
    out.push({ key, label: groupLabel(g), ...(g.kind ? { kind: g.kind } : {}), members: list });
  }
  return out;
}

/** One press of a zoom button or key. */
const ZOOM_STEP = 1.4;

function Zoom({ onStep, onFit }: { onStep: (by: number) => void; onFit: () => void }) {
  return (
    <fieldset className="dz-gzoom" aria-label="Zoom">
      <button
        type="button"
        aria-label="Zoom in"
        title="Closer (+)"
        onClick={() => onStep(ZOOM_STEP)}
      >
        <Icon name="plus" size={16} />
      </button>
      <button
        type="button"
        aria-label="Zoom out"
        title="Farther (−)"
        onClick={() => onStep(1 / ZOOM_STEP)}
      >
        <Icon name="minus" size={16} />
      </button>
      <button type="button" aria-label="Fit" title="The whole graph (0)" onClick={onFit}>
        <Icon name="fit" size={16} />
      </button>
    </fieldset>
  );
}

// ---------- outline ----------

function Outline({
  nav,
  tree,
  filter,
  found,
  onFind,
  onLetGo,
  open,
  selected,
  onToggle,
  onSelect,
}: {
  nav: RefObject<HTMLElement | null>;
  tree: Tree;
  filter: string;
  /** What answers the filter; only that is listed then, whatever is open. */
  found: readonly GKey[] | undefined;
  onFind: (key: GKey) => void;
  onLetGo: () => void;
  open: ReadonlySet<GroupKey>;
  selected: GKey | undefined;
  onToggle: (key: GroupKey) => void;
  onSelect: (key: GKey) => void;
}) {
  // The row of what was picked on the graph comes into view; only the list scrolls, not the page.
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = scroll.current;
    const row = selected && list?.querySelector("[data-selected]");
    if (!list || !row) return;
    const [box, at] = [list.getBoundingClientRect(), row.getBoundingClientRect()];
    const room = Math.min(at.height, box.height / 4);
    if (at.top < box.top + room) list.scrollTop -= box.top + room - at.top;
    else if (at.bottom > box.bottom - room) list.scrollTop += at.bottom - box.bottom + room;
  }, [selected]);
  // How many of the found ones are in a group.
  const inside = useMemo(() => {
    if (!found) return undefined;
    const n = new Map<GKey, number>(found.map((key) => [key, 1]));
    for (const key of found) for (const g of ancestors(tree, key)) n.set(g, (n.get(g) ?? 0) + 1);
    return n;
  }, [tree, found]);
  const at = selected && found ? found.indexOf(selected) : -1;
  const step = (by: number) => {
    if (!found?.length) return;
    const next = at < 0 ? (by > 0 ? 0 : found.length - 1) : at + by + found.length;
    onFind(found[next % found.length] as GKey);
  };
  // What the filter lists may be in a closed group.
  const pick = (key: GKey) => (inside && key !== selected ? onFind(key) : onSelect(key));
  // One stop of the Tab key: the row that had the focus last, else the selected one, else the first.
  const [last, setLast] = useState<GKey>();
  const listed = (key: GKey | undefined): key is GKey =>
    key !== undefined &&
    (isGroup(key) ? tree.groups.has(key) : tree.leaves.has(key)) &&
    (inside ? inside.has(key) : ancestors(tree, key).every((g) => open.has(g)));
  const first = tree.roots.find((r) => !inside || inside.has(r));
  const stop = listed(last) ? last : listed(selected) ? selected : first;
  const itemOf = (el: EventTarget) => (el as Element).closest<HTMLElement>('[role="treeitem"]');
  const onKey = (e: KeyPress<HTMLUListElement>) => {
    const item = itemOf(e.target);
    const key = item?.dataset.key as GKey | undefined;
    if (!item || !key || e.ctrlKey || e.metaKey || e.altKey) return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const at = all.indexOf(item);
    const isOpen = item.getAttribute("aria-expanded");
    let to: HTMLElement | null | undefined;
    if (e.key === "ArrowDown") to = all[at + 1];
    else if (e.key === "ArrowUp") to = all[at - 1];
    else if (e.key === "Home") to = all[0];
    else if (e.key === "End") to = all.at(-1);
    else if (e.key === "ArrowRight") {
      if (isOpen === "true") to = all[at + 1];
      else if (isOpen && isGroup(key)) onToggle(key);
    } else if (e.key === "ArrowLeft") {
      // What the filter lists is open whatever is said here.
      if (isOpen === "true" && !inside && isGroup(key)) onToggle(key);
      else to = item.parentElement && itemOf(item.parentElement);
    } else if (e.key === "Enter" || e.key === " ") pick(key);
    else return;
    e.preventDefault();
    to?.focus();
  };
  const row = (key: GKey, depth: number): ReactNode => {
    if (inside && !inside.has(key)) return null;
    const g = isGroup(key) ? (tree.groups.get(key) as Group) : undefined;
    const l = isGroup(key) ? undefined : (tree.leaves.get(key) as Leaf);
    const label = g ? groupLabel(g) : (l as Leaf).name;
    const isOpen = !!g && (inside !== undefined || open.has(key as GroupKey));
    const count = g && (inside?.get(key) ?? g.leaves);
    return (
      <li
        key={key}
        role="treeitem"
        data-key={key}
        tabIndex={key === stop ? 0 : -1}
        // The label is in two pieces, to be cut between them.
        aria-label={count === undefined ? label : `${label}, ${plural(count, "item")}`}
        aria-level={depth + 1}
        aria-selected={selected === key}
        aria-expanded={g ? isOpen : undefined}
      >
        <div
          className="dz-gorow"
          style={{ paddingLeft: 4 + depth * 14 }}
          data-selected={selected === key ? "" : undefined}
          data-dead={l?.status === "dead" ? "" : undefined}
          data-ghost={l?.agent?.ghost ? "" : undefined}
        >
          <span className="dz-gotoggle" data-toggle={g && !inside ? "" : undefined}>
            {g && !inside && <Icon name="forward" size={12} />}
          </span>
          <span className="dz-goname">
            <KindIcon kind={g ? (g.kind ?? "vendors") : (l as Leaf).kind} size={15} />
            <span className="dz-golabel" title={l?.file ? `${label}\n${l.file}` : label}>
              <MiddleCut end={6} text={label} />
            </span>
            {count !== undefined && <span className="dz-gocount">{formatNumber(count)}</span>}
          </span>
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: the group of a tree, not of a form */}
        {isOpen && <ul role="group">{g?.children.map((c) => row(c, depth + 1))}</ul>}
      </li>
    );
  };
  return (
    <nav className="dz-goutline" aria-label="Outline" ref={nav}>
      <FilterField
        title="Enter: the next one. Shift+Enter: the one before"
        count={found && (at >= 0 ? `${at + 1} of ${found.length}` : formatNumber(found.length))}
        filter={filter}
        onKeyDown={(e) => {
          if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
          else if (e.key === "ArrowDown")
            nav.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
          else if (e.key === "Escape" && selected) onLetGo();
          else return;
          e.preventDefault();
        }}
      />
      <div className="dz-golist" ref={scroll}>
        {found?.length === 0 ? (
          <p>No component with this in its name or path</p>
        ) : (
          <ul
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a tree in the way of the ARIA patterns
            role="tree"
            aria-label="Groups and components"
            onKeyDown={onKey}
            onFocus={(e) => setLast(itemOf(e.target)?.dataset.key as GKey | undefined)}
            onClick={(e) => {
              const key = itemOf(e.target)?.dataset.key as GKey | undefined;
              if (!key) return;
              if (isGroup(key) && (e.target as Element).closest("[data-toggle]")) onToggle(key);
              else pick(key);
            }}
          >
            {tree.roots.map((r) => row(r, 0))}
          </ul>
        )}
      </div>
    </nav>
  );
}

/** Filters the outline and the table by name or path. Escape clears it. */
function FilterField({
  filter,
  count,
  title,
  onKeyDown,
}: {
  filter: string;
  count: string | undefined;
  title?: string;
  onKeyDown?: (e: KeyPress<HTMLInputElement>) => void;
}) {
  const setFilter = (filter: string) => useLayout.setState({ filter });
  return (
    <div className="dz-gofind">
      <Icon name="search" size={14} />
      <input
        type="search"
        aria-label="Filter by name or path"
        placeholder="Filter by name or path"
        title={title}
        spellCheck={false}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && filter) {
            setFilter("");
            e.preventDefault();
          } else onKeyDown?.(e);
        }}
      />
      <output>{count}</output>
    </div>
  );
}

// ---------- details ----------

function Details({
  tree,
  nodeKey,
  hidden,
  open,
  links,
  place,
  onMove,
  onOpen,
  onReveal,
  onAdd,
  onDelete,
  onClose,
}: {
  tree: Tree;
  nodeKey: GKey;
  hidden: ReadonlySet<StructureLinkType>;
  open: ReadonlySet<GroupKey>;
  links: ReturnType<typeof shownLinks>;
  /** Where somebody put it; absent while the graph places it. */
  place: Place | undefined;
  onMove: (to: Place | null) => void;
  onOpen: (key: GroupKey, on: boolean) => void;
  onReveal: (key: GKey) => void;
  onAdd: (kind: AddKind, vendor: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  /** The group whose contents are listed to the end. */
  const [allOf, setAllOf] = useState<GKey>();
  /** Components of one name, such as AGENTS.md, are told apart by their file. */
  const fileOf = (key: GKey) => (isGroup(key) ? undefined : tree.leaves.get(key)?.file);
  const creates = useRpc("initialize").data?.creates;
  const name = nameOf(tree, nodeKey);
  const head = (kind: string, what: string) => (
    <div className="dz-sd-head">
      <div className="min-w-0">
        <div className="dz-sd-kind">
          <KindIcon kind={kind} size={15} />
          {what}
        </div>
        <h2>{name}</h2>
      </div>
      <Button kind="text" size="sm" onClick={onClose} title="Let go (Esc)">
        Close
      </Button>
    </div>
  );

  if (isGroup(nodeKey)) {
    const g = tree.groups.get(nodeKey) as Group;
    const isOpen = open.has(nodeKey);
    const own = links.filter((l) => l.from === nodeKey || l.to === nodeKey);
    const listed = allOf === nodeKey ? g.children.length : Math.min(g.children.length, 40);
    return (
      <aside className="dz-sdetails" aria-label={`Details of ${name}`}>
        {head(g.kind ?? "vendors", levelText(g))}
        <dl className="dz-sd-facts">
          <dt>Inside</dt>
          <dd>{plural(g.leaves, "item")}</dd>
          <dt>
            Size <OriginTag origin="est" />
          </dt>
          <dd>{formatNumber(g.tokens)} tokens</dd>
          {g.dead > 0 && (
            <>
              <dt>
                <Term id="dead-weight" />
              </dt>
              <dd>{plural(g.dead, "item")}</dd>
            </>
          )}
        </dl>
        <div className="dz-sd-actions">
          <Button
            size="sm"
            {...(isOpen ? { kind: "secondary" } : {})}
            onClick={() => onOpen(nodeKey, !isOpen)}
          >
            {isOpen ? "Close group" : "Open group"}
          </Button>
          {g.level === "vendor" && creates?.some((c) => c.vendor === g.vendor) && (
            <Button
              kind="secondary"
              size="sm"
              title={`Create a component for ${vendorLabel(g.vendor)}`}
              onClick={() => onAdd("skill", g.vendor)}
            >
              Add to {vendorLabel(g.vendor)}…
            </Button>
          )}
          {ADDED.filter((k) => g.level !== "vendor" && k === g.kind)
            .filter(() => creates?.some((c) => c.vendor === g.vendor))
            .map((kind) => (
              <Button
                key={kind}
                kind="secondary"
                size="sm"
                title={`For ${vendorLabel(g.vendor)}`}
                onClick={() => onAdd(kind, g.vendor)}
              >
                {addText(kind)}…
              </Button>
            ))}
        </div>
        {own.length > 0 && (
          <section className="dz-sd-group">
            <h3>
              Links <span className="text-muted">{own.length}</span>
            </h3>
            <ul>
              {own.map((l) => {
                const out = l.from === nodeKey;
                const other = out ? l.to : l.from;
                return (
                  <li key={`${l.from}>${l.to}`}>
                    <span className="text-muted">{out ? "to " : "from "}</span>
                    <button
                      type="button"
                      className="dz-link dz-textbtn"
                      title={fileOf(other)}
                      onClick={() => onReveal(other)}
                    >
                      {nameOf(tree, other)}
                    </button>
                    {[...RELATIONS].reverse().map((r) => {
                      const strand = l.strands[r];
                      return strand ? (
                        <div key={r} className="dz-sd-strand">
                          <Stroke relation={r} />
                          {strandText(r, strand)}
                        </div>
                      ) : null;
                    })}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <section className="dz-sd-group">
          <h3>
            Contents <span className="text-muted">{g.children.length}</span>
          </h3>
          <ul>
            {g.children.slice(0, listed).map((c) => (
              <li key={c}>
                <button
                  type="button"
                  className="dz-link dz-textbtn"
                  title={fileOf(c)}
                  onClick={() => onReveal(c)}
                >
                  {nameOf(tree, c)}
                </button>
                {isGroup(c) && (
                  <span className="dz-sd-facts-line">
                    {" "}
                    · {plural(tree.groups.get(c)?.leaves ?? 0, "item")}
                  </span>
                )}
              </li>
            ))}
            {listed < g.children.length && (
              <li>
                <button
                  type="button"
                  className="dz-link dz-textbtn"
                  onClick={() => setAllOf(nodeKey)}
                >
                  Show {g.children.length - listed} more
                </button>
              </li>
            )}
          </ul>
        </section>
        {!isOpen && <PlaceControls name={name} nodeKey={nodeKey} place={place} onMove={onMove} />}
      </aside>
    );
  }

  const leaf = tree.leaves.get(nodeKey) as Leaf;
  const { agent, item } = leaf;
  const own = leafLinks(tree, nodeKey, hidden);
  const from = handsFrom(leaf);
  const gone = deletedAs(leaf);
  const kept = gone && creates && keepReason(gone, creates);
  const sections = (["out", "in"] as const).flatMap((side) =>
    LINK_ORDER.flatMap((t) => {
      const of = own.filter(
        (l) => l.type === t && endKey(side === "out" ? l.from : l.to) === nodeKey,
      );
      return of.length ? [{ side, type: t, links: of }] : [];
    }),
  );
  return (
    <aside className="dz-sdetails" aria-label={`Details of ${name}`}>
      {head(
        leaf.kind,
        agent
          ? agent.ghost
            ? "Agent in the logs only"
            : agent.agent
              ? "Subagent"
              : "Main agent"
          : kindLabel(leaf.kind),
      )}
      <dl className="dz-sd-facts">
        <dt>Vendor</dt>
        <dd>{vendorLabel(leaf.vendor)}</dd>
        {agent && !agent.ghost && (
          <>
            <dt>
              At start <OriginTag origin="est" />
            </dt>
            <dd>
              {formatNumber(agent.total)} tokens
              {agent.unknown > 0 && ` + ${plural(agent.unknown, "item")} of unknown size`}
            </dd>
          </>
        )}
        {agent?.sessions !== undefined && (
          <>
            <dt>
              Ran <OriginTag origin="logs" />
            </dt>
            <dd>in {plural(agent.sessions, "session")}</dd>
          </>
        )}
        {item && (
          <>
            <dt>
              <Term id="layer" />
            </dt>
            <dd>{item.layer}</dd>
            <dt>
              <Term id="load-mode">Loads</Term>
            </dt>
            <dd>{LOAD_TEXT[item.load] ?? item.load}</dd>
            {item.scope && (
              <>
                <dt>Paths</dt>
                <dd className="font-mono">{item.scope.join(", ")}</dd>
              </>
            )}
            {item.event && (
              <>
                <dt>Event</dt>
                <dd>
                  {item.event}
                  {item.matcher ? ` · ${item.matcher}` : ""}
                </dd>
              </>
            )}
            {item.tokens !== null && (
              <>
                <dt>
                  Size <OriginTag origin="est" />
                </dt>
                <dd>{formatNumber(item.tokens)} tokens</dd>
              </>
            )}
            {item.rules !== undefined && (
              <>
                <dt>Rules</dt>
                <dd>{item.rules}</dd>
              </>
            )}
            {leaf.status && (
              <>
                <dt>
                  Use <OriginTag origin="logs" />
                </dt>
                <dd>{STATUS_TEXT[leaf.status](leaf)}</dd>
              </>
            )}
          </>
        )}
        {leaf.file && (
          <>
            <dt>File</dt>
            <dd className="min-w-0">
              <SourceLink location={{ file: leaf.file }} />
            </dd>
          </>
        )}
      </dl>
      <div className="dz-sd-actions">
        <LinkButton size="sm" place={pageOf(leaf)}>
          {agent ? (agent.ghost ? "Open Sessions" : "Open its context") : "Open component page"}
        </LinkButton>
        {from && (
          <Button kind="secondary" size="sm" onClick={() => useHandOff.getState().open({ from })}>
            Hand work to…
          </Button>
        )}
        {gone && creates && !kept && (
          <Button
            kind="secondary"
            size="sm"
            className="dz-danger"
            title="Shows what goes with it first (Del)"
            aria-keyshortcuts="Delete"
            onClick={onDelete}
          >
            Delete…
          </Button>
        )}
      </div>
      {kept && <p className="dz-sd-none">{kept}</p>}
      {whyNoHandOff(leaf) && <p className="dz-sd-none">{whyNoHandOff(leaf)}</p>}
      {item && <RunHold item={item} />}
      {own.length === 0 && <p className="dz-sd-none">No link to show.</p>}
      {sections.map((s) => (
        <section key={`${s.side}-${s.type}`} className="dz-sd-group">
          <h3>
            <Stroke relation={relationOfType(s.type)} type={s.type} />
            {LINK_META[s.type][s.side]} <span className="text-muted">{s.links.length}</span>
          </h3>
          {s.type === "asks" && (
            <p className="dz-sd-asked">
              <span>
                <LevelTag level="info" word="only asked for" /> The model can leave it out, and
                nothing stops it.
              </span>
            </p>
          )}
          <ul>
            {s.links.map((l) => {
              const other = endKey(s.side === "out" ? l.to : l.from);
              return (
                <li key={other}>
                  {s.side === "out" && l.asked?.step && `${l.asked.step.number}. `}
                  <button
                    type="button"
                    className="dz-link dz-textbtn"
                    title={fileOf(other)}
                    onClick={() => onReveal(other)}
                  >
                    {nameOf(tree, other)}
                  </button>
                  {l.asked ? (
                    <Asked
                      asked={l.asked}
                      vendor={leaf.vendor}
                      to={nameOf(tree, endKey(l.to))}
                      from={handsFrom(tree.leaves.get(endKey(l.from) as LeafKey))}
                    />
                  ) : (
                    <LinkFacts link={l} />
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <PlaceControls name={name} nodeKey={nodeKey} place={place} onMove={onMove} />
    </aside>
  );
}

const STEP = 40;
const ARROWS = [
  { text: "←", word: "left", x: -STEP, y: 0 },
  { text: "↑", word: "up", x: 0, y: -STEP },
  { text: "↓", word: "down", x: 0, y: STEP },
  { text: "→", word: "right", x: STEP, y: 0 },
];

/**
 * Moves a node without a mouse; dragging it in the graph does the same.
 * An open group is an area around its members, so it has no place to set.
 */
function PlaceControls({
  name,
  nodeKey,
  place,
  onMove,
}: {
  name: string;
  nodeKey: GKey;
  place: Place | undefined;
  onMove: (to: Place | null) => void;
}) {
  const at = () => place ?? useLayout.getState().whereIs?.(nodeKey) ?? { x: 0, y: 0 };
  return (
    <fieldset className="dz-gplace">
      <legend>Place in the graph</legend>
      {ARROWS.map(({ text, word, x, y }) => (
        <Button
          key={word}
          kind="secondary"
          size="sm"
          aria-label={`Move ${name} ${word}`}
          onClick={() => {
            const from = at();
            onMove({ x: Math.round(from.x + x), y: Math.round(from.y + y) });
          }}
        >
          {text}
        </Button>
      ))}
      {place && (
        <Button kind="text" size="sm" onClick={() => onMove(null)}>
          Let it float
        </Button>
      )}
      <output className="sr-only">
        {place ? `${name} stands at ${place.x}, ${place.y}` : `The graph places ${name}`}
      </output>
    </fieldset>
  );
}

/** Writes the places into the repository, on demand: looking around changes no file. */
function SaveLayout({ saved, problem }: { saved: GraphLayout | undefined; problem?: string }) {
  const transport = useTransport();
  const client = useQueryClient();
  const moved = useLayout((s) => s.moved);
  const [said, setSaid] = useState("");
  const save = useMutation({
    mutationFn: (nodes: LayoutParams["nodes"]) => transport.request("structure/layout", { nodes }),
    onSuccess: (result, nodes) => {
      client.setQueriesData<StructureResult>({ queryKey: ["structure/get"] }, (old) =>
        old ? { ...old, layout: result.layout } : old,
      );
      useLayout.getState().written(nodes, result);
      setSaid(
        result.skipped.length > 0
          ? `Saved. ${plural(result.skipped.length, "node")} left out: not from a file of this repository.`
          : "Layout saved",
      );
    },
  });
  const waiting = changesOf(saved, moved);
  const dirty = Object.keys(waiting).length > 0;
  return (
    <>
      {dirty && (
        <Button
          size="sm"
          disabled={save.isPending || problem !== undefined}
          title={
            problem ?? "Into .daedalyze/layout.json, for everyone who works in this repository"
          }
          onClick={() => save.mutate(waiting)}
        >
          Save layout
        </Button>
      )}
      <output className="dz-gsaid">{problem ?? save.error?.message ?? (dirty ? "" : said)}</output>
    </>
  );
}

/** Whether a component that runs code does so by itself, or when the model wants it. */
function RunHold({ item: { kind, vendor, off } }: { item: StructureItem }) {
  if (kind !== "hook" && kind !== "mcpServer") return null;
  const who = vendorLabel(vendor);
  return (
    <p className="dz-sd-asked">
      {off ? (
        <>
          <LevelTag level="warn" word="off" /> {who} does not run it: {visible(off)}.
        </>
      ) : kind === "hook" ? (
        <>
          <LevelTag level="ok" word="guaranteed" /> {who} runs it at its event, once you allow the
          hooks of this repository. The model cannot leave it out.
        </>
      ) : (
        <>
          <LevelTag level="info" word="up to the model" /> {who} offers its tools; the model decides
          whether to call them.
        </>
      )}
    </p>
  );
}

/** What holds a link that a text asks for, its words, and how to change it. */
function Asked({
  asked,
  vendor,
  from,
  to,
}: {
  asked: AskedLink;
  vendor: string;
  from: HandOffStart["from"] | undefined;
  to: string;
}) {
  const { step } = asked;
  const open = useHandOff.getState().open;
  return (
    <div className="dz-sd-asked">
      <div>
        <q>{visible(asked.quote.replace(/^\d+\. /, ""))}</q>{" "}
        <SourceLink location={{ file: asked.file, line: asked.line }} />
      </div>
      <Hold hold={{ vendor, can: asked.can, reason: asked.reason }} />
      {from && step ? (
        <div className="dz-sd-asked-do">
          <Button
            kind="secondary"
            size="sm"
            aria-label={`Change the step for ${to}`}
            onClick={() => open({ from, step: { to, ...step } })}
          >
            Change…
          </Button>
          <Button
            kind="secondary"
            size="sm"
            aria-label={`Take the step for ${to} away`}
            onClick={() => open({ from, step: { to, ...step }, remove: true })}
          >
            Take away…
          </Button>
        </div>
      ) : (
        <div className="text-muted">Written by hand: change it in the file.</div>
      )}
    </div>
  );
}

const PART_TEXT = { full: "", metadata: "name and description", name: "names only" } as const;

function LinkFacts({ link }: { link: StructureLink }) {
  const bits: string[] = [];
  const used = link.type !== "used" && !!link.uses;
  if (link.part && PART_TEXT[link.part]) bits.push(PART_TEXT[link.part]);
  if (link.tokens != null) bits.push(`${shortTokens(link.tokens)} tok`);
  if (link.uses && !used) bits.push(`${link.uses}×`);
  return (
    <span className="dz-sd-facts-line" title={link.reason}>
      {bits.length > 0 && ` · ${bits.join(" · ")}`}
      {used && (
        <span className="dz-sd-used">
          <Stroke relation="used" />
          used {link.uses}×
        </span>
      )}
      {link.origin === "unknown" && (
        <>
          {" "}
          <OriginTag origin="unknown" />
        </>
      )}
    </span>
  );
}

// ---------- table ----------

/** Rows of the table that are drawn at once: a thousand take seconds. */
const PAGE = 100;

interface Row {
  leaf: Leaf;
  path: string;
}
const SORTS = {
  name: ({ leaf }: Row) => leaf.name,
  vendor: ({ leaf }: Row) => vendorLabel(leaf.vendor),
  group: ({ path }: Row) => path || undefined,
  layer: ({ leaf }: Row) => leaf.item?.layer,
  tokens: ({ leaf }: Row) =>
    leaf.agent
      ? leaf.agent.ghost
        ? undefined
        : leaf.agent.total
      : (leaf.item?.tokens ?? undefined),
  use: ({ leaf }: Row) =>
    leaf.status || leaf.agent?.sessions !== undefined ? leaf.uses : undefined,
};
type SortBy = keyof typeof SORTS;

function GraphTable({
  tree,
  hidden,
  filter,
  found,
}: {
  tree: Tree;
  hidden: ReadonlySet<StructureLinkType>;
  filter: string;
  found: readonly GKey[] | undefined;
}) {
  // Leaves in the order of the outline, each with the path of its groups.
  const rows: Row[] = [];
  const wanted = found && new Set(found);
  const walk = (key: GKey, path: string[]) => {
    if (isGroup(key)) {
      const g = tree.groups.get(key) as Group;
      const next = g.level === "vendor" ? path : [...path, groupLabel(g)];
      for (const c of g.children) walk(c, next);
    } else if (!wanted || wanted.has(key))
      rows.push({ leaf: tree.leaves.get(key) as Leaf, path: path.join(" / ") });
  };
  for (const r of tree.roots) walk(r, []);
  const MAX_NAMES = 6;
  const describe = (key: LeafKey, side: "out" | "in") => {
    const list = leafLinks(tree, key, hidden).filter(
      (l) => endKey(side === "out" ? l.from : l.to) === key,
    );
    return LINK_ORDER.flatMap((t) => {
      const of = list.filter((l) => l.type === t);
      if (of.length === 0) return [];
      const names = of.map((l) => nameOf(tree, endKey(side === "out" ? l.to : l.from)));
      const more = names.length > MAX_NAMES ? ` and ${names.length - MAX_NAMES} more` : "";
      return [`${LINK_META[t][side]}: ${names.slice(0, MAX_NAMES).join(", ")}${more}`];
    });
  };
  const [sort, setSort] = useState<{ by: SortBy; down: boolean }>();
  const [upTo, setUpTo] = useState(PAGE);
  const sorted = sort
    ? rows.toSorted((a, b) => {
        const [x, y] = [SORTS[sort.by](a), SORTS[sort.by](b)];
        // What has no value comes last either way.
        if (x === undefined || y === undefined)
          return Number(x === undefined) - Number(y === undefined);
        const way =
          typeof x === "number" && typeof y === "number"
            ? x - y
            : String(x).localeCompare(String(y));
        return sort.down ? -way : way;
      })
    : rows;
  const head = (by: SortBy, label: string, tag?: ReactNode) => (
    <th scope="col" aria-sort={sort?.by !== by ? "none" : sort.down ? "descending" : "ascending"}>
      <button
        type="button"
        className="dz-gsort"
        data-down={sort?.by === by && sort.down ? "" : undefined}
        // Numbers the biggest first; the third click brings the order of the outline back.
        onClick={() => {
          const first = by === "tokens" || by === "use";
          if (sort?.by !== by) setSort({ by, down: first });
          else setSort(sort.down === first ? { by, down: !first } : undefined);
        }}
      >
        {label}
        {sort?.by === by && <Icon name="forward" size={11} />}
      </button>
      {tag && <> {tag}</>}
    </th>
  );
  return (
    <div className="dz-gtable">
      <FilterField filter={filter} count={found && formatNumber(found.length)} />
      {rows.length === 0 && <p>No component with this in its name or path</p>}
      {rows.length > 0 && (
        <div className="dz-wtable-wrap">
          <table className="dz-wtable">
            <caption className="sr-only">
              Agents and components of the harness by group, with their links
            </caption>
            <thead>
              <tr>
                {head("name", "Component")}
                {head("vendor", "Vendor")}
                {head("group", "Group")}
                {head("layer", "Layer")}
                {head("tokens", "Tokens", <OriginTag origin="est" />)}
                <th scope="col">Links out</th>
                <th scope="col">Links in</th>
                {head("use", "Use", <OriginTag origin="logs" />)}
              </tr>
            </thead>
            <tbody>
              {sorted.slice(0, upTo).map(({ leaf, path }) => (
                <tr key={leaf.key}>
                  <th scope="row">
                    <PlaceLink place={pageOf(leaf)}>{leaf.name}</PlaceLink>
                  </th>
                  <td>{vendorLabel(leaf.vendor)}</td>
                  <td>{path}</td>
                  <td>{leaf.item?.layer ?? "—"}</td>
                  <td>
                    {leaf.agent
                      ? leaf.agent.ghost
                        ? "—"
                        : `${formatNumber(leaf.agent.total)} at start`
                      : leaf.item?.tokens == null
                        ? "—"
                        : formatNumber(leaf.item.tokens)}
                  </td>
                  <td>
                    {describe(leaf.key, "out").map((t) => (
                      <div key={t}>{t}</div>
                    ))}
                  </td>
                  <td>
                    {describe(leaf.key, "in").map((t) => (
                      <div key={t}>{t}</div>
                    ))}
                  </td>
                  <td data-status={leaf.status} className="dz-wtable-st">
                    {leaf.status
                      ? STATUS_TEXT[leaf.status](leaf)
                      : leaf.agent?.sessions !== undefined
                        ? `ran in ${plural(leaf.agent.sessions, "session")}`
                        : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > upTo && (
        <Button kind="secondary" size="sm" onClick={() => setUpTo((n) => n + PAGE)}>
          Show {Math.min(PAGE, rows.length - upTo)} more of {formatNumber(rows.length)}
        </Button>
      )}
    </div>
  );
}

// ---------- legend ----------

function Legend({
  kinds,
  asked,
  assumed,
  sessions,
}: {
  kinds: readonly string[];
  asked: boolean;
  assumed: boolean;
  sessions: boolean;
}) {
  return (
    <div className="dz-mlegend">
      {kinds.map((k) => (
        <span key={k}>
          <KindIcon kind={k} size={14} />
          {kindLabel(k, { plural: true })}
        </span>
      ))}
      <span>number in a circle = items inside, a double-click opens the group</span>
      <span>round arrow at a skill, command or subagent = drag it to an agent to hand work on</span>
      {asked && <span>long dashes = only a text asks for it, the model can leave it out</span>}
      {assumed && <span>dotted line = the vendor docs do not say for sure</span>}
      {!sessions && <span>import the logs to see which links the sessions used</span>}
    </div>
  );
}
