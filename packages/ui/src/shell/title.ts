import { useEffect } from "react";
import { useRpc } from "../api.ts";
import { nodeDisplayName, sessionName } from "../labels.ts";
import { ROUTE_TITLES, useUi } from "../store.ts";

/** The name of what is open, for a component or a session; the screen otherwise. */
function useSubject(): string {
  const route = useUi((s) => s.route);
  const nodeId = useUi((s) => s.nodeId);
  const session = useUi((s) => s.session);
  const onItem = route === "item" && nodeId !== undefined;
  const onSession = route === "session" && session !== undefined;
  const ir = useRpc("workspace/ir", undefined, { enabled: onItem }).data;
  const detail = useRpc("sessions/get", session ?? { vendor: "", sessionId: "" }, {
    enabled: onSession,
  }).data;
  const node = onItem ? ir?.nodes.find((n) => n.id === nodeId) : undefined;
  if (node) return nodeDisplayName(node);
  if (onSession && detail)
    return sessionName({ ...detail.session, summary: detail.summary, label: detail.label });
  return ROUTE_TITLES[route];
}

/** Tabs of the browser and its history tell the places apart by the title of the page. */
export function useDocumentTitle(): void {
  const subject = useSubject();
  useEffect(() => {
    document.title = `${subject} · Daedalyze`;
  }, [subject]);
}
