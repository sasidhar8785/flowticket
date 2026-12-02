import { useConfirm } from '@/components/common/ConfirmDialog';
import React, { useState, useEffect, useRef, useCallback } from "react";
import { useAuth } from '@/contexts/AuthContext';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Separator } from "@/components/ui/separator";
import { useNavigate } from "react-router";
import { Settings, Plus, AlertTriangle, Users, Clock, GripVertical, Ban, Trash2, Edit, X, ExternalLink, MoveRight, Filter, Search, ChevronDown, ChevronUp, RefreshCw, Pause, MoreHorizontal, CalendarClock, ListPlus, ArrowRightLeft, Columns3 } from "lucide-react";
import { DragDropContext, Droppable, Draggable, DropResult } from '@hello-pangea/dnd';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/hooks/use-toast';
import { boardService, Board, BoardColumn, BoardCard, FilterOptions } from '@/services/BoardService';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { webSocketService } from '@/services/webSocketService';
import { can } from '@/lib/permissions';
import { ticketStatusLabel } from '@/lib/ticket-meta';
import { BoardSettingsDialog } from '@/components/kanban/BoardSettingsDialog';
import { slaChip } from '@/components/kanban/sla';
import { TicketPickerDialog } from '@/components/kanban/TicketPickerDialog';
import { MoveCardDialog } from '@/components/kanban/MoveCardDialog';
import { DueDateDialog } from '@/components/kanban/DueDateDialog';
import { canMoveToBoard, dueDateForSave, dueDateProblem, dueState, toDateInputValue } from '@/components/kanban/board-helpers';

const errorText = (error: unknown, fallback: string): string => (error instanceof Error && error.message ? error.message : fallback);

const KanbanBoard = () => {
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const { user } = useAuth();
  const { tenantId } = useEffectiveTenant();
  const navigate = useNavigate();
  const [boards, setBoards] = useState<Board[]>([]);
  const [selectedBoard, setSelectedBoard] = useState<Board | null>(null);
  const [loading, setLoading] = useState(true);
  const [isCreateBoardOpen, setIsCreateBoardOpen] = useState(false);
  const [isCreateCardOpen, setIsCreateCardOpen] = useState(false);
  const [selectedColumn, setSelectedColumn] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  // Card detail modal state
  const [isCardDetailOpen, setIsCardDetailOpen] = useState(false);
  const [selectedCard, setSelectedCard] = useState<BoardCard | null>(null);
  const [isEditingCard, setIsEditingCard] = useState(false);
  // Card actions: move to another board (dialog), set due date (dialog), add existing tickets (picker)
  const [moveDialog, setMoveDialog] = useState<{ card: BoardCard; boardId?: string } | null>(null);
  const [dueDialogCard, setDueDialogCard] = useState<BoardCard | null>(null);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [editDueBad, setEditDueBad] = useState(false);
  const [editCardData, setEditCardData] = useState({
    title: '',
    description: '',
    priority: 'medium',
    assignee_id: '',
    due_date: ''
  });

  const [newBoard, setNewBoard] = useState({
    name: '',
    description: ''
  });

  // Board filter criteria state
  const [boardFilterCriteria, setBoardFilterCriteria] = useState({
    categories: [] as string[],
    priorities: [] as string[],
    tags: [] as string[],
    assignees: [] as string[],
    auto_sync: true
  });
  const [filterOptions, setFilterOptions] = useState<FilterOptions | null>(null);
  const [showFilterOptions, setShowFilterOptions] = useState(false);

  const [newCard, setNewCard] = useState({
    title: '',
    description: '',
    priority: 'medium',
    assignee_id: '',
    due_date: '',
    createAs: 'ticket' as 'ticket' | 'card'
  });

  // Delete board confirmation state
  const [isDeleteBoardOpen, setIsDeleteBoardOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');

  // Filter state
  const [filters, setFilters] = useState({
    assignee: 'all',
    priority: 'all',
    dueDate: 'all', // all, overdue, today, this-week, no-date
    search: ''
  });
  const [showFilters, setShowFilters] = useState(false);

  // Sync state
  const [syncStatus, setSyncStatus] = useState<{ totalTickets: number; syncedTickets: number; unsyncedTickets: number } | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);

  // Loading / error / display state
  const [loadError, setLoadError] = useState<string | null>(null);
  const [boardLoading, setBoardLoading] = useState(false);
  const [showAllDone, setShowAllDone] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const canConfigure = can(user?.role, 'board.configure');

  // Get tenant ID from localStorage as fallback (more reliable on page reload)
  const getEffectiveTenantId = () => {
    // Priority: React context > localStorage
    if (tenantId) return tenantId;
    return localStorage.getItem('currentTenantId') || null;
  };

  const effectiveTenantId = getEffectiveTenantId();

  // Reset state and reload when tenant changes
  useEffect(() => {
    
    // Skip if no tenant (wait for initialization)
    if (!effectiveTenantId) {
      setLoading(false);
      return;
    }
    
    // Clear previous tenant's data when tenant changes
    selectedBoardId.current = null;
    setSelectedBoard(null);
    setBoards([]);
    setSyncStatus(null);
    setLoadError(null);
    
    // Load new tenant's data
    loadBoards();
    loadSyncStatus();
    loadFilterOptions();
  }, [effectiveTenantId]);

  const loadSyncStatus = async () => {
    try {
      const response = await boardService.getSyncStatus();
      if (response.success) {
        setSyncStatus(response.data);
      }
    } catch (error) {
      // The "missing tickets" hint is optional: a failure here must not interrupt the board.
      console.error('Error loading sync status:', error);
    }
  };

  const loadFilterOptions = async () => {
    try {
      const response = await boardService.getFilterOptions();
      if (response.success) {
        setFilterOptions(response.data);
      }
    } catch (error) {
      console.error('Error loading filter options:', error);
    }
  };

  const handleSyncTickets = async () => {
    if (isSyncing) return;
    
    setIsSyncing(true);
    try {
      const response = await boardService.syncTickets();
      if (response.success) {
        toast({
          title: 'Board updated',
          description: 'Every ticket now has a column on the Tickets Board.'
        });
        await loadSyncStatus();
        await loadBoards();
      }
    } catch (error) {
      console.error('Error syncing tickets:', error);
      toast({
        title: "Couldn't update the board",
        description: errorText(error, 'Try again.'),
        variant: 'destructive'
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const selectedBoardId = useRef<string | null>(null);
  const showAllDoneRef = useRef(false);
  const draggingRef = useRef(false);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Loads the board list and keeps the board that is open (the Tickets Board when nothing is open yet)
  const loadBoards = async () => {
    try {
      if (!selectedBoardId.current) setLoading(true);
      setLoadError(null);
      const response = await boardService.getBoards();
      if (response.success) {
        setBoards(response.data);
        if (response.data.length > 0) {
          const keep = response.data.find((b) => b.id === selectedBoardId.current) || response.data[0];
          await loadBoard(keep.id);
        }
      }
    } catch (error) {
      console.error('Error loading boards:', error);
      setLoadError(errorText(error, 'Something went wrong while loading the boards.'));
    } finally {
      setLoading(false);
    }
  };

  // `quiet` refreshes without the loading skeleton (after a move, or when someone else changed a ticket)
  const loadBoard = async (boardId: string, { quiet = false, allDone }: { quiet?: boolean; allDone?: boolean } = {}) => {
    try {
      if (!quiet) setBoardLoading(true);
      if (selectedBoardId.current !== boardId) {
        selectedBoardId.current = boardId;
        showAllDoneRef.current = false;
        setShowAllDone(false);
      }
      const response = await boardService.getBoard(boardId, { allDone: allDone ?? showAllDoneRef.current });
      if (response.success && selectedBoardId.current === boardId) {
        setSelectedBoard(response.data);
        setLoadError(null);
      }
    } catch (error) {
      console.error('Error loading board:', error);
      if (quiet) {
        toast({ title: "Couldn't refresh the board", description: errorText(error, 'Try again.'), variant: 'destructive' });
      } else {
        setLoadError(errorText(error, 'Something went wrong while loading this board.'));
      }
    } finally {
      if (!quiet) setBoardLoading(false);
    }
  };

  const toggleShowAllDone = () => {
    const next = !showAllDoneRef.current;
    showAllDoneRef.current = next;
    setShowAllDone(next);
    if (selectedBoard) loadBoard(selectedBoard.id, { quiet: true, allDone: next });
  };

  // Live updates: when anyone changes, creates or deletes a ticket, refresh the open board (not while a card is in the air)
  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      if (draggingRef.current) {
        scheduleRefresh();
        return;
      }
      if (selectedBoardId.current) loadBoard(selectedBoardId.current, { quiet: true });
      loadSyncStatus();
    }, 400);
  }, []);

  useEffect(() => {
    webSocketService.initialize();
    const events = ['ticket_updated', 'ticket_created', 'ticket_deleted'];
    events.forEach((event) => webSocketService.on(event, scheduleRefresh));
    return () => {
      events.forEach((event) => webSocketService.off(event, scheduleRefresh));
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, [scheduleRefresh]);

  const createBoard = async () => {
    if (!newBoard.name.trim() || isSubmitting) return;
    
    setIsSubmitting(true);
    try {
      // Build the board data with optional filter criteria
      const hasFilters = boardFilterCriteria.categories.length > 0 ||
                        boardFilterCriteria.priorities.length > 0 ||
                        boardFilterCriteria.tags.length > 0 ||
                        boardFilterCriteria.assignees.length > 0;
      
      const boardData = {
        ...newBoard,
        ...(hasFilters && { filter_criteria: boardFilterCriteria })
      };
      
      const response = await boardService.createBoard(boardData);
      if (response.success) {
        toast({
          title: 'Success',
          description: hasFilters 
            ? `Board created and ${boardData.filter_criteria?.auto_sync ? 'matching tickets auto-synced' : 'ready for filtered tickets'}` 
            : 'Board created successfully'
        });
        setIsCreateBoardOpen(false);
        setNewBoard({ name: '', description: '' });
        setBoardFilterCriteria({ categories: [], priorities: [], tags: [], assignees: [], auto_sync: true });
        setShowFilterOptions(false);
        await loadBoards();
        // Auto-select the new board
        if (response.data?.id) {
          loadBoard(response.data.id);
        }
      } else {
        throw new Error('Failed to create board');
      }
    } catch (error: any) {
      console.error('Error creating board:', error);
      toast({
        title: 'Error',
        description: error?.message || 'Failed to create board',
        variant: 'destructive'
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const defaultCreateAs = (): 'ticket' | 'card' => (selectedBoard?.isManual ? 'card' : 'ticket');

  // Opens the "New card" dialog, optionally with the column already chosen (the + button of a column)
  const openCreateCard = (columnId = '') => {
    setSelectedColumn(columnId);
    setNewCard({ title: '', description: '', priority: 'medium', assignee_id: '', due_date: '', createAs: defaultCreateAs() });
    setIsCreateCardOpen(true);
  };

  const createCard = async () => {
    if (!selectedColumn || !selectedBoard || isSubmitting) return;

    setIsSubmitting(true);
    try {
      const asTicket = newCard.createAs === 'ticket';
      const response = await boardService.createCard({
        title: newCard.title.trim(),
        description: newCard.description,
        board_id: selectedBoard.id,
        column_id: selectedColumn,
        priority: newCard.priority,
        assignee_id: newCard.assignee_id || undefined,
        due_date: !asTicket ? newCard.due_date || undefined : undefined,
        as_ticket: asTicket
      });
      if (response.success) {
        const created = response.data as BoardCard & { onBoard?: boolean };
        toast({
          title: asTicket ? `Ticket ${created.id} created` : 'Card created',
          description: asTicket && created.onBoard === false ? "It doesn't match this board's filters, so you'll find it in the ticket list." : undefined
        });
        setIsCreateCardOpen(false);
        setSelectedColumn('');
        loadBoard(selectedBoard.id, { quiet: true });
        loadSyncStatus();
      }
    } catch (error) {
      console.error('Error creating card:', error);
      toast({
        title: "Couldn't create the card",
        description: errorText(error, 'Try again.'),
        variant: 'destructive'
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Asks the server to move a card; on failure the board is reloaded (the card snaps back) and the reason is shown.
  const persistMove = async (cardId: string, columnId: string, position: number, beforeCardId: string | null, title: string, columnName: string) => {
    if (!selectedBoard) return;
    try {
      await boardService.moveCard(cardId, {
        board_id: selectedBoard.id,
        column_id: columnId,
        position,
        before_card_id: beforeCardId
      });
      setAnnouncement(`${title} moved to ${columnName}`);
      // Quietly take over the server's order and counts
      loadBoard(selectedBoard.id, { quiet: true });
    } catch (error) {
      console.error('Error moving card:', error);
      await loadBoard(selectedBoard.id, { quiet: true });
      toast({
        title: `Couldn't move "${title}"`,
        description: `${errorText(error, 'Something went wrong.')} The card is back where it was.`,
        variant: 'destructive'
      });
    }
  };

  const onDragStart = () => {
    draggingRef.current = true;
  };

  const onDragEnd = async (result: DropResult) => {
    draggingRef.current = false;
    setDragCardId(null);
    if (!result.destination || !selectedBoard) return;

    const { source, destination, draggableId } = result;

    // Dropped on another board's tab: choose the column there (the card has not moved yet)
    if (destination.droppableId.startsWith('board-tab:')) {
      const dropped = selectedBoard.columns.flatMap(col => col.cards).find(card => card.id === draggableId);
      if (dropped) setMoveDialog({ card: dropped, boardId: destination.droppableId.slice('board-tab:'.length) });
      return;
    }

    if (source.droppableId === destination.droppableId && source.index === destination.index) {
      return;
    }

    const targetColumn = selectedBoard.columns.find(col => col.id === destination.droppableId);
    const sourceColumn = selectedBoard.columns.find(col => col.id === source.droppableId);
    if (!targetColumn || !sourceColumn) return;
    const movedCard = filterCards(sourceColumn.cards)[source.index];
    if (!movedCard) return;

    // A full column refuses new cards (the server checks too); explain before anything moves
    if (targetColumn.wipLimit && source.droppableId !== destination.droppableId && targetColumn.cards.length >= targetColumn.wipLimit) {
      toast({
        title: `"${targetColumn.name}" is full`,
        description: `It holds ${targetColumn.cards.length} of ${targetColumn.wipLimit} cards. Finish or move a card out of it first, or ask an admin to raise the limit.`,
        variant: 'destructive'
      });
      return;
    }

    // The card now below the dropped one, taken from the cards that are visible (filters may hide others)
    const visibleTarget = filterCards(targetColumn.cards).filter(card => card.id !== draggableId);
    const below = visibleTarget[destination.index] || null;
    const beforeCardId = below ? below.id : null;
    const fullTarget = targetColumn.cards.filter(card => card.id !== draggableId);
    const position = beforeCardId ? fullTarget.findIndex(card => card.id === beforeCardId) : fullTarget.length;

    // Optimistic update - the card jumps to its new place immediately
    const updatedColumns = selectedBoard.columns.map(col => {
      if (col.id === sourceColumn.id && col.id === targetColumn.id) {
        const cards = fullTarget.slice();
        cards.splice(position, 0, movedCard);
        return { ...col, cards };
      }
      if (col.id === sourceColumn.id) {
        return { ...col, cards: col.cards.filter(card => card.id !== draggableId) };
      }
      if (col.id === targetColumn.id) {
        const cards = fullTarget.slice();
        cards.splice(position, 0, movedCard);
        return { ...col, cards };
      }
      return col;
    });
    setSelectedBoard({ ...selectedBoard, columns: updatedColumns });

    await persistMove(draggableId, targetColumn.id, position, beforeCardId, movedCard.title, targetColumn.name);
  };

  // Keyboard / touch alternative to dragging: "Move to column" in the card dialog
  const moveSelectedCardToColumn = async (columnId: string) => {
    if (!selectedCard || !selectedBoard || isSubmitting) return;
    const column = selectedBoard.columns.find(col => col.id === columnId);
    if (!column) return;
    setIsSubmitting(true);
    setIsCardDetailOpen(false);
    await persistMove(selectedCard.id, columnId, column.cards.filter(card => card.id !== selectedCard.id).length, null, selectedCard.title, column.name);
    setIsSubmitting(false);
  };

  // Quick move of any card to a column of the open board (the card menu's "Move to column"), without opening the card
  const moveCardToColumn = async (card: BoardCard, columnId: string) => {
    if (!selectedBoard || isSubmitting) return;
    const column = selectedBoard.columns.find(col => col.id === columnId);
    if (!column) return;
    await persistMove(card.id, columnId, column.cards.filter(c => c.id !== card.id).length, null, card.title, column.name);
  };

  // The "..." menu of a card: every card action without opening it (and a keyboard / touch way to move it)
  const renderCardMenu = (card: BoardCard) => {
    if (!selectedBoard) return null;
    const currentColumn = selectedBoard.columns.find(col => col.cards.some(c => c.id === card.id));
    const otherColumns = selectedBoard.columns.filter(col => col.id !== currentColumn?.id);
    const stop = (e: React.SyntheticEvent) => e.stopPropagation();
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="-my-1 -mr-2 h-11 w-11 shrink-0"
            aria-label={`Actions for ${card.ticket_id ? `ticket ${card.ticket_id}` : 'card'}: ${card.title}`}
            onClick={stop}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60" onClick={stop}>
          <DropdownMenuLabel className="truncate">{card.ticket_id || 'Card'}</DropdownMenuLabel>
          <DropdownMenuItem className="min-h-[44px]" onSelect={() => handleCardClick(card)}>
            <ExternalLink className="mr-2 h-4 w-4" aria-hidden="true" />
            Open details
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-[44px]" onSelect={() => setDueDialogCard(card)}>
            <CalendarClock className="mr-2 h-4 w-4" aria-hidden="true" />
            Set due date…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {otherColumns.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="min-h-[44px]">
                <Columns3 className="mr-2 h-4 w-4" aria-hidden="true" />
                Move to column
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-56">
                {otherColumns.map(col => (
                  <DropdownMenuItem key={col.id} className="min-h-[44px]" onSelect={() => moveCardToColumn(card, col.id)}>
                    <span className="mr-2 h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: col.color || '#6B7280' }} aria-hidden="true" />
                    <span className="truncate">{col.name}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuItem className="min-h-[44px]" onSelect={() => setMoveDialog({ card })}>
            <ArrowRightLeft className="mr-2 h-4 w-4" aria-hidden="true" />
            Move to another board…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case 'low': return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10';
      case 'medium': return 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10';
      case 'high': return 'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400 hover:bg-orange-500/10';
      case 'critical': return 'border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/10';
      default: return 'bg-muted text-muted-foreground hover:bg-muted';
    }
  };

  // Enterprise color palette - professional, accessible, consistent
  // Based on IBM Carbon Design System / Microsoft Fluent UI color principles
  const ENTERPRISE_COLORS = {
    // Category Colors - Professional palette
    categories: {
      'bug': '#DA1E28',              // Red - Issues
      'technical-issue': '#A2191F',  // Darker Red
      'incident': '#750E13',         // Dark Red - Severity
      'security': '#6929C4',         // Purple - Security
      'Security': '#6929C4',
      'infrastructure': '#0043CE',   // Blue - Infrastructure
      'Infrastructure': '#0043CE',
      'performance': '#007D79',      // Teal - Performance
      'Performance': '#007D79',
      'feature': '#0F62FE',          // Primary Blue - Features
      'Feature Request': '#0F62FE',
      'Feature Enhancement': '#1192E8',
      'enhancement': '#1192E8',      // Cyan Blue - Enhancements
      'ui-ux': '#9F1853',            // Magenta - Design
      'UI/UX': '#9F1853',
      'authentication': '#8A3FFC',   // Violet - Auth
      'Authentication': '#8A3FFC',
      'payment': '#005D5D',          // Dark Teal - Financial
      'Payment': '#005D5D',
      'billing': '#005D5D',
      'notification': '#00539A',     // Blue - Notifications
      'Notifications': '#00539A',
      'search': '#002D9C',           // Navy - Search
      'Search': '#002D9C',
      'reporting': '#004144',        // Dark Cyan - Reports
      'Reporting': '#004144',
      'documentation': '#491D8B',    // Deep Purple - Docs
      'integration': '#0072C3',      // Blue - Integration
      'database': '#012749',         // Dark Navy - Data
      'api': '#003A6D',              // Steel Blue - API
      'general': '#525252',          // Gray 70 - Default
      'technical': '#393939',        // Gray 80 - Technical
      'support': '#4589FF',          // Blue 50 - Support
      'maintenance': '#6F6F6F'       // Gray 60 - Maintenance
    } as Record<string, string>
  };

  // Get category color for left border of cards - Enterprise palette
  const getCategoryColor = (category: string): string => {
    const normalizedCategory = category?.toLowerCase().replace(/\s+/g, '-') || 'general';
    return ENTERPRISE_COLORS.categories[category] || 
           ENTERPRISE_COLORS.categories[normalizedCategory] || 
           '#525252';
  };

  // Card click handler - open detail modal
  const handleCardClick = (card: BoardCard) => {
    setSelectedCard(card);
    setEditCardData({
      title: card.title || '',
      description: card.description || '',
      priority: card.priority || 'medium',
      assignee_id: card.assignee_id || '',
      due_date: toDateInputValue(card.due_date)
    });
    setEditDueBad(false);
    setIsEditingCard(false);
    setIsCardDetailOpen(true);
  };

  // Update card (a ticket card changes the ticket itself, the due date included)
  const handleUpdateCard = async () => {
    if (!selectedCard || !selectedBoard || isSubmitting) return;
    if (dueDateProblem(editCardData.due_date, editDueBad)) return;
    // The due date is only sent when it was changed here: saving other fields must not shift its time of day
    const dueChanged = editCardData.due_date !== toDateInputValue(selectedCard.due_date);

    setIsSubmitting(true);
    try {
      await boardService.updateCard(selectedCard.id, {
        title: editCardData.title.trim(),
        description: editCardData.description,
        priority: editCardData.priority,
        assignee_id: editCardData.assignee_id || null,
        ...(dueChanged ? { due_date: dueDateForSave(editCardData.due_date) } : {})
      });
      
      toast({ title: selectedCard.ticket_id ? 'Ticket updated' : 'Card updated' });
      
      setIsEditingCard(false);
      setIsCardDetailOpen(false);
      loadBoard(selectedBoard.id, { quiet: true });
    } catch (error) {
      console.error('Error updating card:', error);
      toast({
        title: "Couldn't save your changes",
        description: errorText(error, 'Try again.'),
        variant: 'destructive'
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Delete a board-only card, or take a ticket off a board that was filled by hand. Tickets themselves are closed or
  // deleted on the ticket page.
  const handleDeleteCard = async () => {
    if (!selectedCard || !selectedBoard || isSubmitting) return;
    const isTicket = Boolean(selectedCard.ticket_id);

    if (!(await confirmAction(isTicket
      ? { title: 'Remove this ticket from the board?', description: 'The ticket itself is not deleted. You can add it back later.', confirmLabel: 'Remove from board', destructive: true }
      : { title: 'Delete this card?', description: 'This can\'t be undone.', confirmLabel: 'Delete card', destructive: true }))) return;

    setIsSubmitting(true);
    try {
      if (isTicket) await boardService.removeTicketFromBoard(selectedBoard.id, selectedCard.id);
      else await boardService.deleteCard(selectedCard.id);
      
      toast({ title: isTicket ? 'Removed from the board' : 'Card deleted' });
      
      setIsCardDetailOpen(false);
      setSelectedCard(null);
      loadBoard(selectedBoard.id, { quiet: true });
    } catch (error) {
      console.error('Error deleting card:', error);
      toast({
        title: isTicket ? "Couldn't remove the ticket" : "Couldn't delete the card",
        description: errorText(error, 'Try again.'),
        variant: 'destructive'
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Delete board
  // Open delete board confirmation dialog
  const openDeleteBoardDialog = () => {
    if (!selectedBoard) return;

    // Prevent deleting Tickets Board
    if (selectedBoard.name === 'Tickets Board') {
      toast({
        title: 'Cannot Delete',
        description: 'The Tickets Board is a system board that syncs with tickets and cannot be deleted.',
        variant: 'destructive'
      });
      return;
    }

    setDeleteConfirmText('');
    setIsDeleteBoardOpen(true);
  };

  const handleDeleteBoard = async () => {
    if (!selectedBoard || isSubmitting) return;

    // Verify typed confirmation matches board name
    if (deleteConfirmText !== selectedBoard.name) {
      toast({
        title: 'Confirmation Failed',
        description: 'Please type the exact board name to confirm deletion.',
        variant: 'destructive'
      });
      return;
    }

    setIsSubmitting(true);
    try {
      await boardService.deleteBoard(selectedBoard.id);
      
      toast({
        title: 'Board Deleted',
        description: `Board "${selectedBoard.name}" and all its contents have been permanently deleted.`
      });
      
      setIsDeleteBoardOpen(false);
      setDeleteConfirmText('');
      setSelectedBoard(null);
      await loadBoards();
    } catch (error) {
      console.error('Error deleting board:', error);
      toast({
        title: "Couldn't delete the board",
        description: errorText(error, 'Try again.'),
        variant: 'destructive'
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // The move dialog (card menu, the card dialog, or a card dropped on a board tab) calls this after the card moved
  const handleMovedToBoard = () => {
    setIsCardDetailOpen(false);
    setSelectedCard(null);
    if (selectedBoard) loadBoard(selectedBoard.id, { quiet: true });
    loadBoards();
    loadSyncStatus();
  };

  // Sets or clears the due date of a card (a ticket card changes the ticket, with a history entry). The card shows the
  // new date, and its overdue state, at once; the board is reloaded from the server afterwards.
  const saveDueDate = async (card: BoardCard, due: string | null) => {
    if (!selectedBoard) return;
    const previous = selectedBoard;
    setSelectedBoard({
      ...selectedBoard,
      columns: selectedBoard.columns.map((col) => ({ ...col, cards: col.cards.map((c) => (c.id === card.id ? { ...c, due_date: due || undefined } : c)) })),
    });
    try {
      await boardService.updateCard(card.id, { due_date: due });
      toast({ title: due ? 'Due date saved' : 'Due date cleared', description: card.ticket_id ? `${card.ticket_id} was updated.` : undefined });
      setAnnouncement(due ? `Due date of ${card.title} saved` : `Due date of ${card.title} cleared`);
      loadBoard(selectedBoard.id, { quiet: true });
    } catch (error) {
      setSelectedBoard(previous);
      loadBoard(selectedBoard.id, { quiet: true });
      throw error;
    }
  };

  // Get unique assignees from all cards
  const getUniqueAssignees = (): string[] => {
    if (!selectedBoard) return [];
    const assignees = new Set<string>();
    selectedBoard.columns.forEach(col => {
      col.cards.forEach(card => {
        if (card.assignee_name) assignees.add(card.assignee_name);
      });
    });
    return Array.from(assignees).sort();
  };

  // Filter cards based on current filters
  const filterCards = (cards: BoardCard[]): BoardCard[] => {
    return cards.filter(card => {
      // Search filter
      if (filters.search) {
        const searchLower = filters.search.toLowerCase();
        const matchesSearch = 
          card.title?.toLowerCase().includes(searchLower) ||
          card.description?.toLowerCase().includes(searchLower) ||
          card.assignee_name?.toLowerCase().includes(searchLower);
        if (!matchesSearch) return false;
      }

      // Assignee filter
      if (filters.assignee !== 'all') {
        if (filters.assignee === 'unassigned') {
          if (card.assignee_name) return false;
        } else if (card.assignee_name !== filters.assignee) {
          return false;
        }
      }

      // Priority filter
      if (filters.priority !== 'all' && card.priority !== filters.priority) {
        return false;
      }

      // Due date filter
      if (filters.dueDate !== 'all') {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const cardDate = card.due_date ? new Date(card.due_date) : null;
        
        switch (filters.dueDate) {
          case 'overdue':
            if (!cardDate || cardDate >= today) return false;
            break;
          case 'today': {
            if (!cardDate) return false;
            const cardDay = new Date(cardDate);
            cardDay.setHours(0, 0, 0, 0);
            if (cardDay.getTime() !== today.getTime()) return false;
            break;
          }
          case 'this-week': {
            if (!cardDate) return false;
            const weekEnd = new Date(today);
            weekEnd.setDate(weekEnd.getDate() + 7);
            if (cardDate < today || cardDate > weekEnd) return false;
            break;
          }
          case 'no-date':
            if (card.due_date) return false;
            break;
        }
      }

      return true;
    });
  };

  // Check if any filters are active
  const hasActiveFilters = filters.assignee !== 'all' || 
    filters.priority !== 'all' || 
    filters.dueDate !== 'all' || 
    filters.search !== '';

  // Clear all filters
  const clearFilters = () => {
    setFilters({
      assignee: 'all',
      priority: 'all',
      dueDate: 'all',
      search: ''
    });
  };

  // Count total filtered cards
  const getFilteredCardCount = (): { total: number; filtered: number } => {
    if (!selectedBoard) return { total: 0, filtered: 0 };
    let total = 0;
    let filtered = 0;
    selectedBoard.columns.forEach(col => {
      total += col.cards.length;
      filtered += filterCards(col.cards).length;
    });
    return { total, filtered };
  };

  const getPriorityIcon = (priority: string) => {
    switch (priority) {
      case 'critical': return <AlertTriangle className="h-3 w-3" />;
      default: return null;
    }
  };

  if (loading) {
    return (
      <div className="space-y-6" role="status" aria-live="polite">
        <span className="sr-only">Loading boards…</span>
        <div className="space-y-2">
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-5 w-80 max-w-full" />
        </div>
        <div className="flex gap-4 overflow-hidden">
          {[0, 1, 2, 3].map((column) => (
            <div key={column} className="min-w-72 flex-1 space-y-3 rounded-lg border bg-card p-4">
              <Skeleton className="h-6 w-32" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (loadError && !selectedBoard) {
    return (
      <div className="mx-auto max-w-lg space-y-4 py-16 text-center" role="alert">
        <AlertTriangle className="mx-auto h-8 w-8 text-destructive" aria-hidden="true" />
        <h1 className="text-2xl font-semibold">The board couldn't load</h1>
        <p className="text-muted-foreground">{loadError}</p>
        <Button className="min-h-[44px]" onClick={() => { loadBoards(); loadSyncStatus(); }}>
          <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">Kanban board</h1>
          <p className="text-muted-foreground">Move tickets and cards through your workflow.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/* Sync Status & Button */}
          {canConfigure && syncStatus && syncStatus.unsyncedTickets > 0 && (
            <Button 
              variant="outline" 
              onClick={handleSyncTickets}
              disabled={isSyncing}
              className="min-h-[44px]"
            >
              <RefreshCw className={`h-4 w-4 mr-2 ${isSyncing ? 'animate-spin' : ''}`} aria-hidden="true" />
              {isSyncing ? 'Updating…' : `Show ${syncStatus.unsyncedTickets} missing ${syncStatus.unsyncedTickets === 1 ? 'ticket' : 'tickets'} on the board`}
            </Button>
          )}
          <Select
            value={selectedBoard?.id || ''}
            onValueChange={(value) => {
              const board = boards.find(b => b.id === value);
              if (board) {
                loadBoard(board.id);
              }
            }}
          >
            <SelectTrigger aria-label="Board" className="min-h-[44px] w-48">
              <SelectValue placeholder="Choose a board" />
            </SelectTrigger>
            <SelectContent>
              {boards.map((board) => (
                <SelectItem key={board.id} value={board.id}>
                  {board.name}
                  {typeof board.ticketCount === 'number' && <span className="ml-2 text-muted-foreground">{board.ticketCount}</span>}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {canConfigure && <Dialog open={isCreateBoardOpen} onOpenChange={(open) => {
            setIsCreateBoardOpen(open);
            if (open) {
              loadFilterOptions();
            } else {
              setShowFilterOptions(false);
              setBoardFilterCriteria({ categories: [], priorities: [], tags: [], assignees: [], auto_sync: true });
            }
          }}>
            <DialogTrigger asChild>
              <Button className="min-h-[44px]">
                <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
                New board
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>New board</DialogTitle>
                <DialogDescription>
                  Create a board. You can optionally fill it automatically with tickets that match a category, priority, tag or assignee.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div>
                  <Label htmlFor="board-name">Name</Label>
                  <Input
                    id="board-name"
                    className="min-h-[44px]"
                    value={newBoard.name}
                    onChange={(e) => setNewBoard({ ...newBoard, name: e.target.value })}
                    placeholder="Bug tracker"
                  />
                </div>
                <div>
                  <Label htmlFor="board-description">Description</Label>
                  <Textarea
                    id="board-description"
                    value={newBoard.description}
                    onChange={(e) => setNewBoard({ ...newBoard, description: e.target.value })}
                    placeholder="What this board is for"
                  />
                </div>
                
                {/* Filter Options Toggle */}
                <div className="border rounded-lg p-3">
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full flex items-center justify-between p-0 min-h-[44px]"
                    aria-expanded={showFilterOptions}
                    onClick={() => setShowFilterOptions(!showFilterOptions)}
                  >
                    <span className="flex items-center gap-2 text-sm font-medium">
                      <Filter className="h-4 w-4" />
                      Fill automatically (optional)
                    </span>
                    {showFilterOptions ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </Button>
                  <p className="text-xs text-muted-foreground mt-1">
                    Add tickets that match the criteria you choose.
                  </p>
                  
                  {showFilterOptions && filterOptions && (
                    <div className="mt-4 space-y-4">
                      {/* Categories */}
                      <div>
                        <Label className="text-sm font-medium">Categories</Label>
                        <div className="flex flex-wrap gap-2 mt-2 max-h-32 overflow-y-auto">
                          {filterOptions.categories.length === 0 ? (
                            <span className="text-sm text-muted-foreground">No categories yet</span>
                          ) : (
                            filterOptions.categories.map((cat) => (
                              <label key={cat} className="flex min-h-[44px] items-center gap-2 cursor-pointer">
                                <Checkbox
                                  checked={boardFilterCriteria.categories.includes(cat)}
                                  onCheckedChange={(checked) => {
                                    setBoardFilterCriteria(prev => ({
                                      ...prev,
                                      categories: checked 
                                        ? [...prev.categories, cat]
                                        : prev.categories.filter(c => c !== cat)
                                    }));
                                  }}
                                />
                                <span className="text-sm">{cat}</span>
                              </label>
                            ))
                          )}
                        </div>
                      </div>

                      {/* Priorities */}
                      <div>
                        <Label className="text-sm font-medium">Priorities</Label>
                        <div className="flex flex-wrap gap-2 mt-2">
                          {filterOptions.priorities.map((priority) => (
                            <label key={priority} className="flex min-h-[44px] items-center gap-2 cursor-pointer">
                              <Checkbox
                                checked={boardFilterCriteria.priorities.includes(priority)}
                                onCheckedChange={(checked) => {
                                  setBoardFilterCriteria(prev => ({
                                    ...prev,
                                    priorities: checked 
                                      ? [...prev.priorities, priority]
                                      : prev.priorities.filter(p => p !== priority)
                                  }));
                                }}
                              />
                              <Badge variant={
                                priority === 'critical' ? 'destructive' :
                                priority === 'high' ? 'default' :
                                priority === 'medium' ? 'secondary' : 'outline'
                              } className="capitalize">
                                {priority}
                              </Badge>
                            </label>
                          ))}
                        </div>
                      </div>

                      {/* Tags */}
                      {filterOptions.tags.length > 0 && (
                        <div>
                          <Label className="text-sm font-medium">Tags</Label>
                          <div className="flex flex-wrap gap-2 mt-2 max-h-24 overflow-y-auto">
                            {filterOptions.tags.map((tag) => (
                              <label key={tag} className="flex min-h-[44px] items-center gap-2 cursor-pointer">
                                <Checkbox
                                  checked={boardFilterCriteria.tags.includes(tag)}
                                  onCheckedChange={(checked) => {
                                    setBoardFilterCriteria(prev => ({
                                      ...prev,
                                      tags: checked 
                                        ? [...prev.tags, tag]
                                        : prev.tags.filter(t => t !== tag)
                                    }));
                                  }}
                                />
                                <span className="text-sm">{tag}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Assignees */}
                      {filterOptions.assignees.length > 0 && (
                        <div>
                          <Label className="text-sm font-medium">Assignees</Label>
                          <div className="flex flex-wrap gap-2 mt-2 max-h-24 overflow-y-auto">
                            {filterOptions.assignees.map((assignee) => (
                              <label key={assignee.id} className="flex min-h-[44px] items-center gap-2 cursor-pointer">
                                <Checkbox
                                  checked={boardFilterCriteria.assignees.includes(assignee.id)}
                                  onCheckedChange={(checked) => {
                                    setBoardFilterCriteria(prev => ({
                                      ...prev,
                                      assignees: checked 
                                        ? [...prev.assignees, assignee.id]
                                        : prev.assignees.filter(a => a !== assignee.id)
                                    }));
                                  }}
                                />
                                <span className="text-sm">{assignee.name}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Auto-sync option */}
                      <div className="flex items-center justify-between pt-2 border-t">
                        <div>
                          <Label className="text-sm font-medium">Auto-sync new tickets</Label>
                          <p className="text-xs text-muted-foreground">
                            Add matching tickets when they're created
                          </p>
                        </div>
                        <Checkbox
                          checked={boardFilterCriteria.auto_sync}
                          onCheckedChange={(checked) => {
                            setBoardFilterCriteria(prev => ({
                              ...prev,
                              auto_sync: checked === true
                            }));
                          }}
                        />
                      </div>

                      {/* Summary of selected filters */}
                      {(boardFilterCriteria.categories.length > 0 || 
                        boardFilterCriteria.priorities.length > 0 ||
                        boardFilterCriteria.tags.length > 0 ||
                        boardFilterCriteria.assignees.length > 0) && (
                        <div className="bg-primary/10 p-2 rounded text-sm">
                          <strong>Selected:</strong>{' '}
                          {boardFilterCriteria.categories.length > 0 && `${boardFilterCriteria.categories.length} categories`}
                          {boardFilterCriteria.priorities.length > 0 && `, ${boardFilterCriteria.priorities.length} priorities`}
                          {boardFilterCriteria.tags.length > 0 && `, ${boardFilterCriteria.tags.length} tags`}
                          {boardFilterCriteria.assignees.length > 0 && `, ${boardFilterCriteria.assignees.length} assignees`}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" className="min-h-[44px]" onClick={() => setIsCreateBoardOpen(false)} disabled={isSubmitting}>
                  Cancel
                </Button>
                <Button className="min-h-[44px]" onClick={createBoard} disabled={!newBoard.name.trim() || isSubmitting}>
                  {isSubmitting ? 'Creating…' : 'Create board'}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>}
        </div>
      </div>

      {/* Board Content */}
      {selectedBoard ? (
        <div className="bg-muted/50 rounded-lg p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="min-w-0">
              <h2 className="text-xl font-semibold break-words">{selectedBoard.name}</h2>
              {selectedBoard.description && (
                <p className="text-muted-foreground mt-1">{selectedBoard.description}</p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {/* Filter Toggle Button */}
              <Button 
                variant={hasActiveFilters ? "default" : "outline"}
                onClick={() => setShowFilters(!showFilters)}
                aria-expanded={showFilters}
                className="min-h-[44px]"
              >
                <Filter className="h-4 w-4 mr-2" aria-hidden="true" />
                Filters
                {hasActiveFilters && (
                  <Badge variant="secondary" className="ml-2">
                    {getFilteredCardCount().filtered}/{getFilteredCardCount().total}
                  </Badge>
                )}
                {showFilters ? <ChevronUp className="h-4 w-4 ml-2" /> : <ChevronDown className="h-4 w-4 ml-2" />}
              </Button>
              {canConfigure && (
                <Button variant="outline" onClick={() => setIsSettingsOpen(true)} className="min-h-[44px]">
                  <Settings className="h-4 w-4 mr-2" aria-hidden="true" />
                  Board settings
                </Button>
              )}
              {/* Delete Board Button - admins only, never for the Tickets Board */}
              {canConfigure && !selectedBoard.isSystem && selectedBoard.name !== 'Tickets Board' && (
                <Button 
                  variant="outline" 
                  onClick={openDeleteBoardDialog}
                  disabled={isSubmitting}
                  className="min-h-[44px] text-destructive border-destructive/30 hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4 mr-2" aria-hidden="true" />
                  Delete board
                </Button>
              )}
              {selectedBoard.isManual && (
                <Button variant="outline" className="min-h-[44px]" onClick={() => setIsPickerOpen(true)}>
                  <ListPlus className="h-4 w-4 mr-2" aria-hidden="true" />
                  Add existing tickets
                </Button>
              )}
              <Button variant="outline" className="min-h-[44px]" onClick={() => openCreateCard()}>
                <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
                Add card
              </Button>
              <Dialog open={isCreateCardOpen} onOpenChange={setIsCreateCardOpen}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>New card</DialogTitle>
                  <DialogDescription>
                    Add a card to a column on this board.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                  <div>
                    <Label htmlFor="card-column">Column</Label>
                    <Select value={selectedColumn} onValueChange={setSelectedColumn}>
                      <SelectTrigger id="card-column" className="min-h-[44px]">
                        <SelectValue placeholder="Choose a column" />
                      </SelectTrigger>
                      <SelectContent>
                        {selectedBoard.columns.map((column) => (
                          <SelectItem key={column.id} value={column.id}>
                            {column.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="card-kind">Create as</Label>
                    <Select value={newCard.createAs} onValueChange={(value: 'ticket' | 'card') => setNewCard({ ...newCard, createAs: value })}>
                      <SelectTrigger id="card-kind" className="min-h-[44px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ticket">Ticket</SelectItem>
                        <SelectItem value="card">Board-only card</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {newCard.createAs === 'ticket'
                        ? 'A real ticket with the status of the column. It also shows in the ticket list.'
                        : 'A note on this board only. It is not a ticket.'}
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="card-title">Title</Label>
                    <Input
                      id="card-title"
                      className="min-h-[44px]"
                      value={newCard.title}
                      maxLength={255}
                      onChange={(e) => setNewCard({ ...newCard, title: e.target.value })}
                      placeholder="Short summary"
                    />
                  </div>
                  <div>
                    <Label htmlFor="card-description">Description</Label>
                    <Textarea
                      id="card-description"
                      value={newCard.description}
                      onChange={(e) => setNewCard({ ...newCard, description: e.target.value })}
                      placeholder="Details (optional)"
                    />
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="card-priority">Priority</Label>
                      <Select 
                        value={newCard.priority} 
                        onValueChange={(value) => setNewCard({ ...newCard, priority: value })}
                      >
                        <SelectTrigger id="card-priority" className="min-h-[44px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="low">Low</SelectItem>
                          <SelectItem value="medium">Medium</SelectItem>
                          <SelectItem value="high">High</SelectItem>
                          <SelectItem value="critical">Critical</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="card-assignee">Assignee</Label>
                      <Select value={newCard.assignee_id || 'none'} onValueChange={(value) => setNewCard({ ...newCard, assignee_id: value === 'none' ? '' : value })}>
                        <SelectTrigger id="card-assignee" className="min-h-[44px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Unassigned</SelectItem>
                          {(filterOptions?.assignees || []).map((person) => (
                            <SelectItem key={person.id} value={person.id}>{person.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  {newCard.createAs === 'card' && (
                    <div>
                      <Label htmlFor="card-due-date">Due date</Label>
                      <Input
                        id="card-due-date"
                        className="min-h-[44px]"
                        type="date"
                        value={newCard.due_date}
                        onChange={(e) => setNewCard({ ...newCard, due_date: e.target.value })}
                      />
                    </div>
                  )}
                </div>
                <DialogFooter>
                  <Button variant="outline" className="min-h-[44px]" onClick={() => setIsCreateCardOpen(false)} disabled={isSubmitting}>
                    Cancel
                  </Button>
                  <Button
                    className="min-h-[44px]"
                    onClick={createCard}
                    disabled={!newCard.title.trim() || !selectedColumn || isSubmitting}
                  >
                    {isSubmitting ? 'Creating…' : newCard.createAs === 'ticket' ? 'Create ticket' : 'Create card'}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            </div>
          </div>

          {selectedBoard.unplacedCount ? (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="status">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span className="flex-1">
                {selectedBoard.unplacedCount} {selectedBoard.unplacedCount === 1 ? 'ticket is' : 'tickets are'} not shown because no column on this board shows their status.
                {canConfigure ? ' Add a column for it in Board settings.' : ' Ask an admin to add a column for it.'}
              </span>
            </div>
          ) : null}

          {/* Filter Panel */}
          {showFilters && (
            <div className="bg-card rounded-lg border p-4 mb-4 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-medium text-foreground flex items-center gap-2">
                  <Filter className="h-4 w-4" />
                  Filter cards
                </h3>
                {hasActiveFilters && (
                  <Button variant="ghost" className="min-h-[44px]" onClick={clearFilters}>
                    <X className="h-4 w-4 mr-1" aria-hidden="true" />
                    Clear filters
                  </Button>
                )}
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* Search */}
                <div className="space-y-2">
                  <Label htmlFor="card-search" className="text-sm text-muted-foreground">Search</Label>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="card-search"
                      placeholder="Search cards"
                      value={filters.search}
                      onChange={(e) => setFilters({ ...filters, search: e.target.value })}
                      className="min-h-[44px] pl-9"
                    />
                  </div>
                </div>

                {/* Assignee Filter */}
                <div className="space-y-2">
                  <Label htmlFor="filter-assignee" className="text-sm text-muted-foreground">Assignee</Label>
                  <Select 
                    value={filters.assignee} 
                    onValueChange={(value) => setFilters({ ...filters, assignee: value })}
                  >
                    <SelectTrigger id="filter-assignee" className="min-h-[44px]">
                      <SelectValue placeholder="All assignees" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All assignees</SelectItem>
                      <SelectItem value="unassigned">Unassigned</SelectItem>
                      {getUniqueAssignees().map((assignee) => (
                        <SelectItem key={assignee} value={assignee}>
                          {assignee}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Priority Filter */}
                <div className="space-y-2">
                  <Label htmlFor="filter-priority" className="text-sm text-muted-foreground">Priority</Label>
                  <Select 
                    value={filters.priority} 
                    onValueChange={(value) => setFilters({ ...filters, priority: value })}
                  >
                    <SelectTrigger id="filter-priority" className="min-h-[44px]">
                      <SelectValue placeholder="All priorities" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All priorities</SelectItem>
                      <SelectItem value="critical">Critical</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="low">Low</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Due Date Filter */}
                <div className="space-y-2">
                  <Label htmlFor="filter-due" className="text-sm text-muted-foreground">Due date</Label>
                  <Select 
                    value={filters.dueDate} 
                    onValueChange={(value) => setFilters({ ...filters, dueDate: value })}
                  >
                    <SelectTrigger id="filter-due" className="min-h-[44px]">
                      <SelectValue placeholder="All dates" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All dates</SelectItem>
                      <SelectItem value="overdue">Overdue</SelectItem>
                      <SelectItem value="today">Due today</SelectItem>
                      <SelectItem value="this-week">Due this week</SelectItem>
                      <SelectItem value="no-date">No due date</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {hasActiveFilters && (
                <div className="text-sm text-muted-foreground pt-2 border-t">
                  Showing {getFilteredCardCount().filtered} of {getFilteredCardCount().total} cards
                </div>
              )}
            </div>
          )}

          {(selectedBoard.columns.some(col => (col.hiddenCount || 0) > 0) || showAllDone) && (
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>
                {showAllDone
                  ? 'Showing all finished tickets.'
                  : `Finished tickets older than ${selectedBoard.windowDays || 30} days are folded away (${selectedBoard.columns.reduce((n, col) => n + (col.hiddenCount || 0), 0)}).`}
              </span>
              <Button variant="ghost" className="min-h-[44px] px-3" onClick={toggleShowAllDone}>
                {showAllDone ? 'Show recent only' : 'Show all'}
              </Button>
            </div>
          )}

          {/* Kanban Columns with Enterprise Drag-and-Drop */}
          <DragDropContext onBeforeCapture={(before) => setDragCardId(before.draggableId)} onDragStart={onDragStart} onDragEnd={onDragEnd}>
            {boards.length > 1 && (
              <nav aria-label="Boards" className="mb-3">
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {boards.map((b) => {
                    const isCurrent = b.id === selectedBoard.id;
                    const dragged = dragCardId ? selectedBoard.columns.flatMap(col => col.cards).find(card => card.id === dragCardId) : null;
                    const canDrop = Boolean(dragged) && canMoveToBoard(dragged!, b, selectedBoard.id);
                    return (
                      <Droppable key={b.id} droppableId={`board-tab:${b.id}`} isDropDisabled={!canDrop}>
                        {(provided, snapshot) => (
                          <div ref={provided.innerRef} {...provided.droppableProps} className="shrink-0">
                            <button
                              type="button"
                              aria-current={isCurrent ? 'page' : undefined}
                              onClick={() => { if (!isCurrent) loadBoard(b.id); }}
                              className={`flex min-h-[44px] max-w-[14rem] items-center gap-2 rounded-lg border px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                snapshot.isDraggingOver ? 'border-primary bg-primary/15 text-foreground ring-2 ring-primary'
                                  : dragged && canDrop ? 'border-dashed border-primary/60 bg-primary/5'
                                  : dragged ? 'opacity-50'
                                  : isCurrent ? 'border-primary bg-primary text-primary-foreground'
                                  : 'bg-card text-foreground hover:bg-muted'
                              }`}
                            >
                              <span className="truncate">{b.name}</span>
                              {typeof b.ticketCount === 'number' && <span className={`text-xs ${isCurrent && !dragged ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>{b.ticketCount}</span>}
                            </button>
                            <div className="hidden">{provided.placeholder}</div>
                          </div>
                        )}
                      </Droppable>
                    );
                  })}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">Drag a card onto a board to move it there, or use the card's menu.</p>
              </nav>
            )}
            <div className="flex snap-x gap-4 overflow-x-auto pb-4" role="group" aria-label={`${selectedBoard.name} columns`}>
              {selectedBoard.columns.map((column) => {
                const filteredCards = filterCards(column.cards);
                const isAtWipLimit = column.wipLimit && column.cards.length >= column.wipLimit;
                const isOverWipLimit = column.wipLimit && column.cards.length > column.wipLimit;
                
                return (
                  <section key={column.id} aria-labelledby={`column-${column.id}`} className="flex min-w-[18rem] flex-1 basis-72 snap-start flex-col">
                    <div className={`flex min-h-0 flex-1 flex-col rounded-lg border bg-card shadow-sm ${isOverWipLimit ? 'border-destructive/50' : ''}`}>
                      {/* Column color indicator bar */}
                      <div 
                        className="h-1.5 rounded-t-lg" 
                        style={{ backgroundColor: column.color || '#6B7280' }}
                      />
                      <div className="border-b p-4">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <div 
                              className="h-3 w-3 shrink-0 rounded-full" 
                              style={{ backgroundColor: column.color || '#6B7280' }}
                              title={column.mappedStatus ? `Shows tickets that are ${ticketStatusLabel(column.mappedStatus).toLowerCase()}` : undefined}
                            />
                            <h3 id={`column-${column.id}`} className="truncate font-medium text-foreground">{column.name}</h3>
                          </div>
                          <div className="flex items-center gap-1">
                            <Badge 
                              variant={isOverWipLimit ? "destructive" : isAtWipLimit ? "secondary" : "outline"} 
                              className="shrink-0 whitespace-nowrap text-xs"
                            >
                              {hasActiveFilters ? `${filteredCards.length}/${column.cards.length}` : column.cards.length}
                              {column.wipLimit && ` / ${column.wipLimit}`}
                            </Badge>
                            {isAtWipLimit && !isOverWipLimit && (
                              <Ban className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-label="Card limit reached" />
                            )}
                            {isOverWipLimit && (
                              <AlertTriangle className="h-4 w-4 text-destructive" aria-label="Over the card limit" />
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-11 w-11 shrink-0"
                              aria-label={`Add a card to ${column.name}`}
                              onClick={() => openCreateCard(column.id)}
                            >
                              <Plus className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                        {column.wipLimit && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {isAtWipLimit ? `Full: ${column.cards.length} of ${column.wipLimit} cards. New cards can't be added until one moves out.` : `Card limit: ${column.wipLimit}`}
                          </p>
                        )}
                      </div>
                      <Droppable droppableId={column.id}>
                        {(provided, snapshot) => (
                          <div
                            ref={provided.innerRef}
                            {...provided.droppableProps}
                            className={`min-h-32 max-h-[calc(100vh-22rem)] overflow-y-auto p-4 transition-colors ${
                              snapshot.isDraggingOver 
                                ? isAtWipLimit && snapshot.draggingFromThisWith == null
                                  ? 'bg-destructive/10'
                                  : 'bg-primary/10'
                                : ''
                            }`}
                          >
                            {filteredCards.map((card, index) => {
                              const sla = slaChip(card);
                              const due = dueState(card.due_date, card.status);
                              const statusDiffers = Boolean(card.status) && card.status !== column.mappedStatus;
                              return (
                              <Draggable key={card.id} draggableId={card.id} index={index}>
                                {(provided, snapshot) => (
                                  <div
                                    ref={provided.innerRef}
                                    {...provided.draggableProps}
                                    className="mb-3"
                                  >
                                    <Card 
                                      className={`cursor-pointer transition-shadow duration-200 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                        snapshot.isDragging ? 'shadow-lg' : ''
                                      } ${card.priority === 'critical' ? 'bg-destructive/5 ring-1 ring-destructive/30' : ''}`}
                                      role="button"
                                      tabIndex={0}
                                      aria-label={`Open ${card.ticket_id ? `ticket ${card.ticket_id}: ` : 'card '}${card.title}`}
                                      onClick={() => handleCardClick(card)}
                                      onKeyDown={(e) => {
                                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                                          e.preventDefault();
                                          handleCardClick(card);
                                        }
                                      }}
                                      style={{
                                        borderLeft: `4px solid ${getCategoryColor(card.category || 'general')}`
                                      }}
                                    >
                                      <CardContent className="p-3">
                                        <div className="flex items-start gap-2">
                                          <div
                                            {...provided.dragHandleProps}
                                            className="-my-1 -ml-3 flex h-11 w-11 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            aria-label={`Drag ${card.title}. Press space to pick it up, then use the arrow keys.`}
                                          >
                                            <GripVertical className="h-4 w-4" aria-hidden="true" />
                                          </div>
                                          <div className="min-w-0 flex-1 space-y-2">
                                            <div className="flex items-start justify-between gap-2">
                                              <div className="min-w-0 flex-1">
                                                {card.ticket_id && <p className="font-mono text-xs text-muted-foreground">{card.ticket_id}</p>}
                                                <h4 className="break-words text-sm font-medium">{card.title}</h4>
                                              </div>
                                              {card.priority === 'critical' && (
                                                <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-label="Critical" />
                                              )}
                                            </div>
                                            {card.description && (
                                              <p className="text-xs text-muted-foreground line-clamp-2">
                                                {card.description}
                                              </p>
                                            )}
                                            {/* Category tag - Enterprise styling */}
                                            {card.category && (
                                              <div 
                                                className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium uppercase tracking-wide"
                                                style={{ 
                                                  backgroundColor: `${getCategoryColor(card.category)}15`,
                                                  borderLeft: `2px solid ${getCategoryColor(card.category)}`
                                                }}
                                              >
                                                {card.category}
                                              </div>
                                            )}
                                            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                                              <div className="flex flex-wrap items-center gap-1">
                                                <Badge className={`text-xs ${getPriorityColor(card.priority || 'medium')}`}>
                                                  {getPriorityIcon(card.priority || 'medium')}
                                                  <span className="ml-1">{card.priority || 'medium'}</span>
                                                </Badge>
                                                {statusDiffers && <Badge variant="outline" className="text-xs">{ticketStatusLabel(card.status)}</Badge>}
                                              </div>
                                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                                                {card.assignee_name && (
                                                  <span className="flex items-center gap-1">
                                                    <Users className="h-3 w-3" aria-hidden="true" />
                                                    <span className="max-w-28 truncate" title={card.assignee_name}>{card.assignee_name}</span>
                                                  </span>
                                                )}
                                                {due.tone !== 'none' && (
                                                  <span className={`flex items-center gap-1 ${
                                                    due.tone === 'overdue' ? 'font-medium text-destructive' : due.tone === 'today' ? 'font-medium text-amber-700 dark:text-amber-400' : ''
                                                  }`}>
                                                    <Clock className="h-3 w-3" aria-hidden="true" />
                                                    <span>{due.label}</span>
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                            {sla && (
                                              <p className={`flex items-center gap-1 text-xs ${sla.tone === 'bad' ? 'font-medium text-destructive' : sla.tone === 'warn' ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}>
                                                {card.sla_paused ? <Pause className="h-3 w-3" aria-hidden="true" /> : <Clock className="h-3 w-3" aria-hidden="true" />}
                                                {sla.label}
                                              </p>
                                            )}
                                            {/* Tags */}
                                            {card.tags && card.tags.length > 0 && (
                                              <div className="flex flex-wrap gap-1">
                                                {card.tags.slice(0, 3).map((tag, idx) => (
                                                  <span key={idx} className="text-xs px-1.5 py-0.5 bg-muted/50 text-muted-foreground rounded">
                                                    #{tag}
                                                  </span>
                                                ))}
                                                {card.tags.length > 3 && (
                                                  <span className="text-xs text-muted-foreground">+{card.tags.length - 3}</span>
                                                )}
                                              </div>
                                            )}
                                          </div>
                                          {renderCardMenu(card)}
                                        </div>
                                      </CardContent>
                                    </Card>
                                  </div>
                                )}
                              </Draggable>
                              );
                            })}
                            {filteredCards.length === 0 && !snapshot.isDraggingOver && (
                              <p className="py-4 text-center text-sm text-muted-foreground">
                                {hasActiveFilters && column.cards.length > 0 ? 'No cards match the filters' : 'No cards yet. Drop one here or use the + button.'}
                              </p>
                            )}
                            {provided.placeholder}
                          </div>
                        )}
                      </Droppable>
                    </div>
                  </section>
                );
              })}
            </div>
          </DragDropContext>
          <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
        </div>
      ) : (
        <div className="text-center py-12 space-y-4">
          <h2 className="text-xl font-semibold">There are no boards yet</h2>
          <p className="text-muted-foreground">
            {canConfigure ? 'Create one to start organising work.' : 'Ask an admin to create one.'}
          </p>
          {canConfigure && (
            <Button className="min-h-[44px]" onClick={() => setIsCreateBoardOpen(true)}>
              <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
              New board
            </Button>
          )}
        </div>
      )}

      {selectedBoard?.isManual && (
        <TicketPickerDialog
          board={selectedBoard}
          open={isPickerOpen}
          onOpenChange={setIsPickerOpen}
          assignees={filterOptions?.assignees || []}
          onAdded={() => { loadBoard(selectedBoard.id, { quiet: true }); loadBoards(); loadSyncStatus(); }}
        />
      )}
      <MoveCardDialog
        card={moveDialog?.card || null}
        board={selectedBoard}
        boards={boards}
        initialBoardId={moveDialog?.boardId}
        open={moveDialog !== null}
        onOpenChange={(open) => { if (!open) setMoveDialog(null); }}
        onMoved={handleMovedToBoard}
      />
      <DueDateDialog
        card={dueDialogCard}
        open={dueDialogCard !== null}
        onOpenChange={(open) => { if (!open) setDueDialogCard(null); }}
        onSave={saveDueDate}
      />
      {selectedBoard && (
        <BoardSettingsDialog
          board={selectedBoard}
          open={isSettingsOpen}
          onOpenChange={setIsSettingsOpen}
          onChanged={() => { loadBoard(selectedBoard.id, { quiet: true }); loadBoards(); }}
        />
      )}

      {/* Card Detail Modal */}
      <Dialog open={isCardDetailOpen} onOpenChange={setIsCardDetailOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <div className="flex items-center justify-between">
              <DialogTitle className="text-lg">
                {isEditingCard ? (selectedCard?.ticket_id ? 'Edit ticket' : 'Edit card') : (selectedCard?.ticket_id ? `Ticket ${selectedCard.ticket_id}` : 'Card details')}
              </DialogTitle>
              <div className="flex items-center space-x-2">
                {!isEditingCard && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11"
                      onClick={() => setIsEditingCard(true)}
                      aria-label={selectedCard?.ticket_id ? 'Edit ticket' : 'Edit card'}
                    >
                      <Edit className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11"
                      onClick={() => { if (selectedCard) setMoveDialog({ card: selectedCard }); }}
                      aria-label="Move to another board"
                    >
                      <MoveRight className="h-4 w-4" />
                    </Button>
                    {(!selectedCard?.ticket_id || selectedBoard?.isManual) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-11 w-11 text-destructive hover:text-destructive"
                        onClick={handleDeleteCard}
                        disabled={isSubmitting}
                        aria-label={selectedCard?.ticket_id ? 'Remove from this board' : 'Delete card'}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          </DialogHeader>

          {selectedCard && (
            <div className="space-y-4">
              {isEditingCard ? (
                // Edit Mode
                <>
                  <div className="space-y-2">
                    <Label htmlFor="edit-title">Title</Label>
                    <Input
                      id="edit-title"
                      className="min-h-[44px]"
                      value={editCardData.title}
                      onChange={(e) => setEditCardData({ ...editCardData, title: e.target.value })}
                      placeholder="Short summary"
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="edit-description">Description</Label>
                    <Textarea
                      id="edit-description"
                      value={editCardData.description}
                      onChange={(e) => setEditCardData({ ...editCardData, description: e.target.value })}
                      placeholder="Details (optional)"
                      rows={4}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="edit-priority">Priority</Label>
                      <Select
                        value={editCardData.priority}
                        onValueChange={(value) => setEditCardData({ ...editCardData, priority: value })}
                      >
                        <SelectTrigger id="edit-priority" className="min-h-[44px]">
                          <SelectValue placeholder="Choose a priority" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="low">Low</SelectItem>
                          <SelectItem value="medium">Medium</SelectItem>
                          <SelectItem value="high">High</SelectItem>
                          <SelectItem value="critical">Critical</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="edit-due-date">Due date</Label>
                      <Input
                        id="edit-due-date"
                        className="min-h-[44px]"
                        type="date"
                        min="1900-01-01"
                        max="2200-12-31"
                        value={editCardData.due_date}
                        aria-invalid={Boolean(dueDateProblem(editCardData.due_date, editDueBad))}
                        onChange={(e) => { setEditCardData({ ...editCardData, due_date: e.target.value }); setEditDueBad(e.target.validity.badInput); }}
                        onBlur={(e) => setEditDueBad(e.target.validity.badInput)}
                      />
                      {dueDateProblem(editCardData.due_date, editDueBad) && (
                        <p className="text-xs font-medium text-destructive" role="alert">{dueDateProblem(editCardData.due_date, editDueBad)}</p>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="edit-assignee">Assignee</Label>
                    <Select
                      value={editCardData.assignee_id || 'none'}
                      onValueChange={(value) => setEditCardData({ ...editCardData, assignee_id: value === 'none' ? '' : value })}
                    >
                      <SelectTrigger id="edit-assignee" className="min-h-[44px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Unassigned</SelectItem>
                        {(filterOptions?.assignees || []).map((person) => (
                          <SelectItem key={person.id} value={person.id}>{person.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </>
              ) : (
                // View Mode
                <>
                  <div>
                    <h3 className="font-semibold text-lg">{selectedCard.title}</h3>
                    {selectedCard.description && (
                      <p className="text-muted-foreground mt-2 whitespace-pre-wrap">{selectedCard.description}</p>
                    )}
                  </div>

                  <Separator />

                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <span className="text-muted-foreground">Priority</span>
                      <div className="mt-1">
                        <Badge className={getPriorityColor(selectedCard.priority || 'medium')}>
                          {selectedCard.priority || 'medium'}
                        </Badge>
                      </div>
                    </div>

                    <div>
                      <span className="text-muted-foreground">Due date</span>
                      <p className={`mt-1 font-medium ${dueState(selectedCard.due_date, selectedCard.status).tone === 'overdue' ? 'text-destructive' : ''}`}>
                        {selectedCard.due_date
                          ? `${new Date(selectedCard.due_date).toLocaleDateString()}${dueState(selectedCard.due_date, selectedCard.status).tone === 'overdue' ? ' (overdue)' : ''}`
                          : 'Not set'}
                      </p>
                      <Button
                        variant="ghost"
                        className="-ml-3 min-h-[44px] px-3"
                        onClick={() => { setIsCardDetailOpen(false); setDueDialogCard(selectedCard); }}
                      >
                        {selectedCard.due_date ? 'Change due date' : 'Set due date'}
                      </Button>
                    </div>

                    <div>
                      <span className="text-muted-foreground">Assignee</span>
                      <p className="mt-1 font-medium flex items-center gap-1">
                        {selectedCard.assignee_name ? (
                          <>
                            <Users className="h-4 w-4" />
                            {selectedCard.assignee_name}
                          </>
                        ) : (
                          <span className="text-muted-foreground">Unassigned</span>
                        )}
                      </p>
                    </div>

                    <div>
                      <span className="text-muted-foreground">Created</span>
                      <p className="mt-1 font-medium">
                        {selectedCard.created_at ? new Date(selectedCard.created_at).toLocaleDateString() : 'Unknown'}
                      </p>
                    </div>

                    {selectedCard.ticket_id && (
                      <div>
                        <span className="text-muted-foreground">Status</span>
                        <p className="mt-1 font-medium">{ticketStatusLabel(selectedCard.status)}</p>
                      </div>
                    )}

                    {slaChip(selectedCard) && (
                      <div>
                        <span className="text-muted-foreground">Service level</span>
                        <p className="mt-1 font-medium">{slaChip(selectedCard)?.label}</p>
                      </div>
                    )}
                  </div>

                  {selectedBoard && selectedBoard.columns.length > 1 && (
                    <div className="space-y-2">
                      <Label htmlFor="card-move-column">Move to column</Label>
                      <Select
                        value={selectedBoard.columns.find(col => col.cards.some(card => card.id === selectedCard.id))?.id || ''}
                        onValueChange={moveSelectedCardToColumn}
                      >
                        <SelectTrigger id="card-move-column" className="min-h-[44px]">
                          <SelectValue placeholder="Choose a column" />
                        </SelectTrigger>
                        <SelectContent>
                          {selectedBoard.columns.map((column) => (
                            <SelectItem key={column.id} value={column.id}>{column.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {selectedCard.ticket_id && (
                        <p className="text-xs text-muted-foreground">Moving a ticket changes its status to the one the column shows.</p>
                      )}
                    </div>
                  )}

                  {selectedCard.ticket_id && (
                    <>
                      <Separator />
                      <div>
                        <span className="text-muted-foreground text-sm">Ticket</span>
                        <div className="mt-1">
                          <Button
                            variant="outline"
                            className="w-full min-h-[44px] justify-between"
                            onClick={() => navigate(`/tickets/${selectedCard.ticket_id}`)}
                          >
                            <span>Open ticket {/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(selectedCard.ticket_id)) ? `#${String(selectedCard.ticket_id).slice(0, 8)}` : selectedCard.ticket_id}</span>
                            <ExternalLink className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          <DialogFooter>
            {isEditingCard ? (
              <>
                <Button 
                  variant="outline" 
                  className="min-h-[44px]"
                  onClick={() => setIsEditingCard(false)}
                  disabled={isSubmitting}
                >
                  Cancel
                </Button>
                <Button
                  className="min-h-[44px]"
                  onClick={handleUpdateCard}
                  disabled={!editCardData.title.trim() || isSubmitting || Boolean(dueDateProblem(editCardData.due_date, editDueBad))}
                >
                  {isSubmitting ? 'Saving…' : 'Save changes'}
                </Button>
              </>
            ) : (
              <Button 
                variant="outline"
                className="min-h-[44px]"
                onClick={() => setIsCardDetailOpen(false)}
              >
                Close
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Board Confirmation Dialog */}
      <Dialog open={isDeleteBoardOpen} onOpenChange={(open) => {
        if (!open) {
          setDeleteConfirmText('');
        }
        setIsDeleteBoardOpen(open);
      }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-destructive flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              Delete board
            </DialogTitle>
            <DialogDescription className="text-left">
              This can't be undone. It permanently deletes the board
              <span className="font-semibold text-foreground"> "{selectedBoard?.name}"</span> and all its columns and cards.
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-4 py-4">
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-4">
              <p className="text-sm text-destructive">
                All {selectedBoard?.columns?.reduce((acc, col) => acc + col.cards.length, 0) || 0} cards on this board are deleted with it.
              </p>
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="delete-confirm" className="text-sm font-medium">
                To confirm, type <span className="font-mono bg-muted/50 px-1 rounded text-destructive">{selectedBoard?.name}</span> below:
              </Label>
              <Input
                id="delete-confirm"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="Board name"
                className="min-h-[44px] border-border"
                autoComplete="off"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button 
              variant="outline" 
              className="min-h-[44px]"
              onClick={() => {
                setIsDeleteBoardOpen(false);
                setDeleteConfirmText('');
              }}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="min-h-[44px]"
              onClick={handleDeleteBoard}
              disabled={deleteConfirmText !== selectedBoard?.name || isSubmitting}
            >
              {isSubmitting ? 'Deleting…' : 'Delete board'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
};

export default KanbanBoard;