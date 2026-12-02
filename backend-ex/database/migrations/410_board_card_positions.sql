-- Kanban board: remember where a ticket card was dropped inside a column, and stop ticket-backed cards from turning
-- into orphan "standalone" cards when their ticket is deleted.
--
-- board_card_positions: the saved order of ticket cards per board (cards that were never placed by hand keep the
--   default order: priority, newest first). Standalone cards keep using board_cards.position.
-- board_cards.ticket_id used ON DELETE SET NULL, so deleting a ticket (SQL, bulk delete, cascade) left its card behind as
--   a board-only card with the ticket's title. The card is removed with the ticket instead.
-- Idempotent.

CREATE TABLE IF NOT EXISTS board_card_positions (
  board_id  uuid        NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  ticket_id varchar(50) NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  position  integer     NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (board_id, ticket_id)
);

CREATE INDEX IF NOT EXISTS idx_board_card_positions_ticket ON board_card_positions (ticket_id);

DO $$
BEGIN
  IF to_regclass('public.board_cards') IS NOT NULL THEN
    ALTER TABLE board_cards DROP CONSTRAINT IF EXISTS fk_board_cards_ticket;
    ALTER TABLE board_cards
      ADD CONSTRAINT fk_board_cards_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE;
  END IF;
END $$;
