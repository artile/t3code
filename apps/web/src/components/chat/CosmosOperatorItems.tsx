import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { CheckIcon, CircleAlertIcon, XIcon } from "lucide-react";

import { useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { cosmosOperatorItemsAtom, submitCosmosOperatorInput } from "~/cosmos/operatorInput";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

/**
 * Fork: operator inputs of a CosmOS thread and Boxer's answer on each. Boxer writes each one to
 * the Project Record before the Run sees it; a failed one never reaches the Harness.
 */
export function CosmosOperatorItems(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadKey: string;
}) {
  const gt = useGT();
  const items = useAtomValue(cosmosOperatorItemsAtom(props.threadKey));
  // The HQ link is public: open it from this device, not through the thread's host.
  const openInSystemBrowser = useOpenInSystemBrowser(null);
  if (items.length === 0) return null;
  const dismiss = (itemId: string) =>
    appAtomRegistry.update(cosmosOperatorItemsAtom(props.threadKey), (current) =>
      current.filter((item) => item.itemId !== itemId),
    );
  return (
    <ul className="mx-auto mb-2 flex w-full max-w-3xl flex-col gap-1 px-1" aria-live="polite">
      {items.map((item) => (
        <li
          key={item.itemId}
          data-testid="cosmos-operator-item"
          className="flex items-start gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
        >
          <span className="mt-0.5 shrink-0">
            {item.status === "pending" ? (
              <Spinner className="size-3.5" />
            ) : item.status === "done" ? (
              <CheckIcon className="size-3.5 text-success" />
            ) : (
              <CircleAlertIcon className="size-3.5 text-destructive" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-foreground">
              {item.kind === "interrupt" ? gt`Stop` : item.text}
            </span>
            <span
              className={
                item.status === "failed" ? "block text-destructive" : "block text-muted-foreground"
              }
            >
              {item.message}
            </span>
          </span>
          {item.hqUrl === undefined ? null : (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void openInSystemBrowser(item.hqUrl ?? "")}
            >
              {gt`Open HQ`}
            </Button>
          )}
          {item.status === "failed" && item.retryable ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void submitCosmosOperatorInput({
                  registry: appAtomRegistry,
                  environmentId: props.environmentId,
                  threadId: props.threadId,
                  threadKey: props.threadKey,
                  kind: item.kind,
                  ...(item.text === null ? {} : { text: item.text }),
                  itemId: item.itemId,
                })
              }
            >
              {gt`Retry`}
            </Button>
          ) : null}
          {item.status === "pending" ? null : (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Dismiss`}
              onClick={() => dismiss(item.itemId)}
            >
              <XIcon />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
