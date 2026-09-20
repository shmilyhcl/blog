import { useState } from 'react';
import { Clipboard } from 'lucide-react';
import PickBoardModal from './PickBoardModal';

interface Props {
  runId: string;
  title?: string;
  summary?: string;
}

/**
 * Small button that opens a picker and POSTs the run to the chosen board as a card.
 * Use in agent panels to push a completed run onto the board.
 */
export default function PushToBoardButton({ runId, title, summary }: Props) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  const handlePick = async (boardId: string, sprintId: string | null) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/boards/${boardId}/cards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title || `Agent 产出 ${new Date().toISOString().slice(0, 10)}`,
          description: summary || `Run: ${runId}`,
          status: 'done',
          sprint_id: sprintId,
          agent_run_id: runId,
          agent_status: 'completed',
          agent_summary: (summary || '').slice(0, 200),
        }),
      });
      if (!res.ok) throw new Error('push failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setShow(true)}
        disabled={busy}
        className="p-1 text-indigo-500 hover:text-indigo-700 rounded hover:bg-indigo-50 disabled:opacity-50"
        title="推送到看板"
      >
        <Clipboard className="w-3 h-3" />
      </button>
      {show && <PickBoardModal onClose={() => setShow(false)} onPick={handlePick} />}
    </>
  );
}
