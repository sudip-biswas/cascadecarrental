-- Brief 31: immediate airport pickup-options message.
--
-- 1. Idempotency column so the send can't fire twice per trip.
-- 2. Retire the old scheduled-template that did the same job (unreliably).

ALTER TABLE trips
  ADD COLUMN IF NOT EXISTS pickup_options_sent_at TIMESTAMPTZ NULL;

-- Disable the old "Booked — airport pickup options" template so the daily
-- tick never double-sends it alongside the new immediate send.
UPDATE message_templates
  SET active = false, updated_at = now()
  WHERE id = '3b2dd035-5b01-4bc3-bb93-20334aab5ba3'
    AND active = true;

-- Cancel any rows from that template still waiting in the queue.
UPDATE scheduled_messages
  SET status = 'cancelled', updated_at = now()
  WHERE template_id = '3b2dd035-5b01-4bc3-bb93-20334aab5ba3'
    AND status = 'scheduled';
