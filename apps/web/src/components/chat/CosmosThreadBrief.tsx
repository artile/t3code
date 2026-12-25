import type { CosmosThreadFacts } from "@t3tools/contracts/cosmosConsole";
import { T, useGT } from "gt-react";
import {
  BellOffIcon,
  CornerDownLeftIcon,
  HourglassIcon,
  MessageCircleIcon,
  UserRoundIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";

const RUN_CLASS: Record<CosmosThreadFacts["runs"][number]["status"], string> = {
  running: "text-info",
  waiting: "text-warning",
  done: "text-muted-foreground",
  failed: "text-destructive",
};

const CHANNELS: Record<string, string> = {
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  email: "Email",
  gmail: "Gmail",
};
const channelName = (channel: string) => CHANNELS[channel] ?? channel;

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * Fork: what a CosmOS T3 thread is a view of (COSM-670): the Chat Post that started it, the Runs
 * of its Role, and the reply sent back to the Chat Room.
 */
export function CosmosThreadBrief(props: { readonly facts: CosmosThreadFacts }) {
  const gt = useGT();
  const { facts } = props;
  const post = facts.chatPost;
  const runStatus = (status: CosmosThreadFacts["runs"][number]["status"]) =>
    status === "running"
      ? gt`running`
      : status === "waiting"
        ? gt`waiting`
        : status === "failed"
          ? gt`failed`
          : gt`done`;
  return (
    <div className="chat-composer-lane w-full shrink-0 pt-3">
      <section
        data-testid="cosmos-thread-brief"
        className="mx-auto w-full max-w-(--chat-content-max-width)"
        aria-label={gt`CosmOS Thread`}
      >
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2.5 text-xs">
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <UserRoundIcon className="size-3.5" />
            <span className="font-medium text-foreground">{facts.role}</span>
            <span>·</span>
            <span>{facts.organization}</span>
            <span>›</span>
            <span>{facts.project}</span>
            <span className="ml-auto flex items-center gap-1">
              <BellOffIcon className="size-3" />
              <T context="CosmOS Runs make no sound and send no notification">Silent</T>
            </span>
          </div>
          {facts.waitingFor !== undefined && facts.runs.at(-1)?.status === "waiting" ? (
            <div
              data-testid="cosmos-thread-waiting"
              className="flex items-start gap-2 rounded-md bg-warning/10 px-2 py-1.5 text-warning"
            >
              <HourglassIcon className="mt-0.5 size-3.5 shrink-0" />
              <span className="text-foreground">
                <span className="font-medium text-warning">
                  <T context="the CosmOS Run waits for something before it goes on">Waits for</T>
                </span>{" "}
                {facts.waitingFor}
              </span>
            </div>
          ) : null}
          {post === undefined ? null : (
            <div className="flex gap-2">
              <MessageCircleIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="text-muted-foreground">
                  {gt`Chat Post · ${{ channel: channelName(post.channel) }} · ${{ room: post.chatRoom }} · ${{ time: clock(post.at) }}`}
                </div>
                <p className="mt-0.5 text-sm text-foreground">
                  {post.author === undefined ? null : (
                    <span className="font-medium">{post.author}: </span>
                  )}
                  {post.text ?? (
                    <span className="text-muted-foreground italic">
                      <T context="the Vault keeps the Chat Post's text closed for this reader">
                        Sealed
                      </T>
                    </span>
                  )}
                </p>
              </div>
            </div>
          )}
          {facts.runs.length === 0 ? null : (
            <ol className="flex flex-col gap-0.5 border-t border-border/60 pt-2">
              {facts.runs.map((entry, index) => {
                return (
                  <li key={entry.id} className="flex items-center gap-1.5">
                    <span className="w-11 shrink-0 text-muted-foreground tabular-nums">
                      {gt`Run ${{ ordinal: index + 1 }}`}
                    </span>
                    <span className={cn("w-14 shrink-0 font-medium", RUN_CLASS[entry.status])}>
                      {runStatus(entry.status)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-foreground/90">
                      {entry.summary}
                    </span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {clock(entry.startedAt)}
                      {entry.endedAt === undefined ? null : ` – ${clock(entry.endedAt)}`}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          {facts.reply === undefined ? null : (
            <div
              data-testid="cosmos-thread-reply"
              className="flex gap-2 border-t border-border/60 pt-2"
            >
              <CornerDownLeftIcon className="mt-0.5 size-3.5 shrink-0 text-success" />
              <div className="min-w-0 flex-1">
                <div className="text-muted-foreground">
                  {gt`Reply sent · ${{ room: facts.reply.chatRoom }} · ${{ time: clock(facts.reply.at) }}`}
                </div>
                <p className="mt-0.5 text-foreground">
                  {facts.reply.text ?? (
                    <span className="text-muted-foreground italic">
                      <T context="the Vault keeps the reply's text closed for this reader">
                        Sealed
                      </T>
                    </span>
                  )}
                </p>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
