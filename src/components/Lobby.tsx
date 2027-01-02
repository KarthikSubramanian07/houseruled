"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Wordmark } from "./Wordmark";
import { Button, ButtonLink } from "./Button";
import { FeltTable } from "./FeltTable";
import { HouseRulesPlaque } from "./HouseRulesPlaque";
import { GameSetup } from "./game/GameSetup";
import { GameTable } from "./game/GameTable";
import { ChatPanel } from "./game/ChatPanel";
import { NameEditor } from "./NameEditor";
import { useOrigin, usePlayer } from "@/lib/use-player";
import { getRoomByCode } from "@/lib/room";
import { joinRoomChannel, type ChannelStatus, type ChatMessage, type RoomChannel } from "@/lib/realtime";
import type { Room, SeatedPlayer } from "@/lib/types";
import type { Action, GameView } from "@/lib/engine/types";

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked */
    }
  }
  return (
    <Button variant="quiet" size="md" onClick={copy} aria-live="polite">
      {copied ? "Copied ✓" : label}
    </Button>
  );
}

const STATUS_STYLES: Record<ChannelStatus, { dot: string; text: string }> = {
  connecting: { dot: "bg-brass", text: "Connecting…" },
  connected: { dot: "bg-brass-bright", text: "Live" },
  demo: { dot: "bg-cream/70", text: "Table demo" },
  error: { dot: "bg-ember", text: "Reconnecting…" },
};

function StatusPill({ status }: { status: ChannelStatus }) {
  const s = STATUS_STYLES[status];
  return (
    <span className="inline-flex items-center gap-2 text-xs text-cream/80" role="status" aria-live="polite">
      <span className={`h-2 w-2 rounded-full ${s.dot}`} aria-hidden />
      {s.text}
    </span>
  );
}

export function Lobby({ code }: { code: string }) {
  const player = usePlayer();
  if (!player.id) {
    return (
      <main id="main-content" tabIndex={-1} className="outline-none flex flex-1 items-center justify-center px-6">
        <p className="font-display text-2xl text-cream/80" role="status">Pulling up a chair…</p>
      </main>
    );
  }
  return <LobbySession key={code} code={code} playerId={player.id} playerName={player.name} />;
}

function LobbySession({ code, playerId, playerName }: { code: string; playerId: string; playerName: string }) {
  const player = { id: playerId, name: playerName };
  const origin = useOrigin();
  const shareUrl = origin ? `${origin}/room/${code}` : "";
  const [room, setRoom] = useState<Room | null | undefined>(undefined);
  const [players, setPlayers] = useState<SeatedPlayer[]>([]);
  const [status, setStatus] = useState<ChannelStatus>("connecting");
  const [lookupFailed, setLookupFailed] = useState(false);
  const [game, setGame] = useState<GameView | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const channelRef = useRef<RoomChannel | null>(null);
  const nameRef = useRef(playerName);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A rename goes over the open connection; reconnecting would lose the seat order.
  useEffect(() => {
    nameRef.current = playerName;
    channelRef.current?.setName(playerName);
  }, [playerName]);

  useEffect(() => {
    let channel: RoomChannel | null = null;
    let cancelled = false;

    (async () => {
      let found: Room | null;
      try {
        found = await getRoomByCode(code, playerId);
      } catch (err) {
        console.error(err);
        if (!cancelled) setLookupFailed(true);
        return;
      }
      if (cancelled) return;
      if (!found) { setRoom(null); return; }
      setRoom(found);
      channel = joinRoomChannel({
        code,
        player: { id: playerId, name: nameRef.current },
        onPlayers: setPlayers,
        onStatus: setStatus,
        onGame: setGame,
        onError: (m) => {
          setErrorMsg(m);
          if (errorTimer.current) clearTimeout(errorTimer.current);
          errorTimer.current = setTimeout(() => setErrorMsg(null), 3500);
        },
        onNotice: (m) => {
          setNoticeMsg(m);
          if (noticeTimer.current) clearTimeout(noticeTimer.current);
          noticeTimer.current = setTimeout(() => setNoticeMsg(null), 4000);
        },
        onChat: (m) => setChat((prev) => [...prev, m].slice(-100)),
      });
      channelRef.current = channel;
    })();

    return () => {
      cancelled = true;
      channelRef.current = null;
      void channel?.destroy();
    };
  }, [code, playerId]);

  if (lookupFailed) {
    return (
      <main id="main-content" tabIndex={-1} className="outline-none flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
        <p className="font-display text-5xl text-brass">Trouble reaching the table</p>
        <p className="max-w-sm text-cream/70">
          We couldn&apos;t look up table{" "}
          <span className="tabular font-display tracking-widest text-cream">{code}</span> just now.
          It&apos;s probably a hiccup - give it another shuffle.
        </p>
        <Button size="lg" onClick={() => window.location.reload()}>Try again</Button>
      </main>
    );
  }
  if (room === null) {
    return (
      <main id="main-content" tabIndex={-1} className="outline-none flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
        <p className="font-display text-5xl text-brass">No table here</p>
        <p className="max-w-sm text-cream/70">
          Nobody&apos;s dealt a game at{" "}
          <span className="tabular font-display tracking-widest text-cream">{code}</span>. The code
          might be mistyped, or the table may have folded.
        </p>
        <ButtonLink href="/" size="lg">Start your own table</ButtonLink>
      </main>
    );
  }
  if (room === undefined) {
    return (
      <main id="main-content" tabIndex={-1} className="outline-none flex flex-1 items-center justify-center px-6">
        <p className="font-display text-2xl text-cream/80" role="status">Pulling up a chair…</p>
      </main>
    );
  }

  const isHost = room.hostId === player.id;
  const startGame = (g: string, r: string[], texts: string[] = []) => channelRef.current?.startGame(g, r, texts);
  const sendAction = (a: Action) => channelRef.current?.sendAction(a);
  const proposeRule = (text: string) => channelRef.current?.proposeRule(text);
  const sendChat = (text: string) => channelRef.current?.sendChat(text);
  const rematch = () => channelRef.current?.rematch();
  const backToLobby = () => channelRef.current?.backToLobby();

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-5 sm:px-10">
        <Wordmark size="sm" />
        <div className="flex items-center gap-4">
          <NameEditor />
          <Link href="/" className="text-sm text-cream/80 no-underline transition-colors hover:text-cream">
            Leave table
          </Link>
        </div>
      </header>

      {errorMsg && (
        <div role="alert" className="mx-auto mb-2 rounded-full border border-ember/50 bg-ember/15 px-4 py-1.5 text-sm text-ember">
          {errorMsg}
        </div>
      )}
      {noticeMsg && (
        <div role="status" className="mx-auto mb-2 rounded-full border border-brass/50 bg-brass/15 px-4 py-1.5 text-sm text-brass">
          {noticeMsg}
        </div>
      )}

      {game ? (
        <main id="main-content" tabIndex={-1} className="outline-none flex flex-1 flex-col gap-6 px-4 pb-16 pt-2 sm:px-8">
          {status !== "connected" && (
            <div className="flex justify-center"><StatusPill status={status} /></div>
          )}
          <GameTable
            view={game}
            isHost={isHost}
            onAction={sendAction}
            onProposeRule={proposeRule}
            onRematch={rematch}
            onBackToLobby={backToLobby}
          />
        </main>
      ) : (
        <main id="main-content" tabIndex={-1} className="outline-none flex flex-1 flex-col gap-10 px-5 pb-16 sm:px-8">
          <section className="flex flex-col items-center gap-4 text-center">
            <div className="flex flex-col items-center gap-1">
              <span className="text-xs uppercase tracking-[0.3em] text-cream/75">Table code</span>
              <span className="tabular font-display text-6xl font-semibold tracking-[0.2em] text-brass sm:text-7xl" aria-label={`Table code ${code.split("").join(" ")}`}>
                {code}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <CopyButton value={code} label="Copy code" />
              {shareUrl && <CopyButton value={shareUrl} label="Copy invite link" />}
            </div>
            <StatusPill status={status} />
          </section>

          <section className="mx-auto flex w-full max-w-5xl flex-col items-center gap-10 lg:flex-row lg:items-start lg:justify-center" aria-label="Table and house rules">
            <div className="w-full flex-1">
              <FeltTable players={players} />
              <p className="mt-2 text-center text-sm text-cream/80" aria-live="polite">
                {players.length === 1 ? "You're the only one at the table." : `${players.length} players at the table.`}
              </p>
            </div>
            <HouseRulesPlaque />
          </section>

          <section className="mx-auto w-full">
            <GameSetup playerCount={players.length} isHost={isHost} onStart={startGame} />
          </section>
        </main>
      )}

      {status !== "demo" && <ChatPanel messages={chat} selfId={player.id} onSend={sendChat} />}
    </>
  );
}
