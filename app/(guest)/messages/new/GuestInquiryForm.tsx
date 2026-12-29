"use client";

import { useState } from "react";
import { Container, Tile, TileTitle } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Props =
  | { type: "host"; hostId: string; hostName: string }
  | { type: "trip"; tripId: string; accessToken: string; hostName: string };

/**
 * Lightweight inquiry form shown to signed-out users on /messages/new.
 * - type="host": pre-booking question (name + email + message)
 * - type="trip": post-booking trip message via access_token (message only)
 */
export function GuestInquiryForm(props: Props) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isHost = props.type === "host";

  if (sent) {
    return (
      <Container className="max-w-[600px] py-12">
        <Tile className="flex flex-col gap-3 p-6">
          <TileTitle>Message sent!</TileTitle>
          <p className="text-[15px] text-slate">
            {isHost
              ? "We've emailed you a link so you can follow the conversation."
              : "Your message has been sent. We've emailed you a link to continue the conversation."}
          </p>
        </Tile>
      </Container>
    );
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!message.trim()) return;
    if (isHost && (!name.trim() || !email.trim())) return;

    setBusy(true);
    setError(null);

    const body =
      props.type === "host"
        ? { type: "host" as const, hostId: props.hostId, name: name.trim(), email: email.trim(), message: message.trim() }
        : { type: "trip" as const, tripId: props.tripId, accessToken: props.accessToken, message: message.trim() };

    const res = await fetch("/api/messages/inquiry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Couldn't send. Try again.");
      return;
    }
    setSent(true);
  }

  return (
    <Container className="max-w-[600px] py-8">
      <Tile className="flex flex-col gap-4 p-6">
        <TileTitle>Message {props.hostName}</TileTitle>
        <form onSubmit={send} className="flex flex-col gap-3">
          {isHost && (
            <>
              <label className="flex flex-col gap-1">
                <span className="text-[13px] font-semibold text-slate">Your name <span className="text-error">*</span></span>
                <Input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Jane Smith"
                  autoComplete="name"
                  required
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[13px] font-semibold text-slate">Email <span className="text-error">*</span></span>
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  required
                />
              </label>
            </>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-[13px] font-semibold text-slate">Message <span className="text-error">*</span></span>
            <textarea
              rows={4}
              maxLength={2000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={isHost ? "What would you like to know?" : "What would you like to tell the host?"}
              className="w-full resize-none rounded-[14px] bg-board px-4 py-3 text-base outline-none placeholder:text-quiet focus:bg-white focus:ring-2 focus:ring-ink"
              required
            />
          </label>
          {error && <p className="text-sm text-error">{error}</p>}
          <Button
            type="submit"
            size="lg"
            disabled={busy || !message.trim() || (isHost && (!name.trim() || !email.trim()))}
          >
            {busy ? "Sending…" : "Send message"}
          </Button>
          {isHost && (
            <p className="text-[13px] text-slate">
              We&apos;ll email you a sign-in link so you can follow the conversation.
            </p>
          )}
        </form>
      </Tile>
    </Container>
  );
}
