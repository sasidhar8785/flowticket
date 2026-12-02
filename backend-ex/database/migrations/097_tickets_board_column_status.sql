-- The auto-created "Tickets Board" inserted its columns without mapped_status / color, so (after 089 added the
-- column with DEFAULT 'open') all four columns were mapped to 'open': every open ticket was rendered in every
-- column and moving a card could never set in_progress / waiting / resolved. Repair existing boards.
UPDATE board_columns bc
   SET mapped_status = CASE bc.name WHEN 'In Progress' THEN 'in_progress' WHEN 'Review' THEN 'waiting' WHEN 'Done' THEN 'resolved' ELSE bc.mapped_status END,
       color = CASE bc.name WHEN 'In Progress' THEN '#3B82F6' WHEN 'Review' THEN '#F59E0B' WHEN 'Done' THEN '#10B981' ELSE bc.color END
  FROM boards b
 WHERE b.id = bc.board_id
   AND b.name = 'Tickets Board'
   AND bc.name IN ('In Progress', 'Review', 'Done')
   AND bc.mapped_status = 'open';
