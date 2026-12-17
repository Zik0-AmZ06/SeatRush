import { Download, Printer, X } from 'lucide-react';
import type { TicketPass } from '../types.ts';
import { formatCurrency, formatEventDate, formatEventTime } from '../lib/format.ts';

interface TicketPassModalProps {
  ticket: TicketPass;
  onClose: () => void;
}

export function TicketPassModal({ ticket, onClose }: TicketPassModalProps) {
  const handleDownloadTextPass = () => {
    const lines = [
      'SEATRUSH ADMISSION PASS',
      '========================================',
      `Ticket ID:         ${ticket.ticketId}`,
      `Booking Reference: ${ticket.bookingReference}`,
      `Event:             ${ticket.eventTitle}`,
      `Venue:             ${ticket.venue}, ${ticket.city}`,
      `Date & Time:       ${formatEventDate(ticket.eventDateIso)} at ${formatEventTime(ticket.eventDateIso)}`,
      `Entry Gate:        ${ticket.gate}`,
      `Holder:            ${ticket.holderName} (${ticket.holderEmail})`,
      '',
      'SEATS:',
      ...ticket.seats.map(
        (s) => `  - Seat ${s.label} (${s.section}, Row ${s.rowLabel}) — ${formatCurrency(s.priceCents)}`,
      ),
      '',
      `Total Paid:        ${formatCurrency(ticket.totalCents)}`,
      `Payment Provider:  ${ticket.paymentProvider}`,
      `Payment Ref:       ${ticket.paymentRef}`,
      `Verification Hash: ${ticket.verificationHash}`,
      `Issued At:         ${ticket.issuedAtIso}`,
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${ticket.bookingReference}-${ticket.ticketId}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Deterministic vector barcode bars derived from verificationHash
  const barcodeBars = ticket.verificationHash.split('').flatMap((ch, idx) => {
    const code = ch.charCodeAt(0);
    return [
      { x: idx * 14, width: (code % 3) + 2 },
      { x: idx * 14 + 6, width: ((code >> 2) % 2) + 1 },
    ];
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Ticket pass ${ticket.ticketId}`}
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="bg-white border border-[#D4D4CE] rounded-lg max-w-xl w-full overflow-hidden shadow-xl">
        <div className="bg-[#111214] text-white px-6 py-5 flex items-start justify-between gap-4">
          <div>
            <div className="font-mono text-xs text-white/70">
              {ticket.ticketId} · {ticket.bookingReference}
            </div>
            <h2 className="mt-1 font-display text-xl font-semibold">
              {ticket.eventTitle}
            </h2>
            <p className="mt-1 text-xs text-white/75">
              {ticket.venue}, {ticket.city} · {formatEventDate(ticket.eventDateIso)} at{' '}
              {formatEventTime(ticket.eventDateIso)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ticket modal"
            className="p-1.5 text-white/70 hover:text-white rounded cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          <div className="grid grid-cols-2 gap-4 text-sm border-b border-[#ECECE8] pb-5">
            <div>
              <div className="text-xs text-[#6B6D72]">Attendee</div>
              <div className="mt-0.5 font-medium text-[#111214]">{ticket.holderName}</div>
              <div className="text-xs text-[#5C5E63]">{ticket.holderEmail}</div>
            </div>
            <div>
              <div className="text-xs text-[#6B6D72]">Entry Gate</div>
              <div className="mt-0.5 font-medium text-[#111214]">{ticket.gate}</div>
              <div className="text-xs text-[#5C5E63]">{ticket.doorsOpenNote}</div>
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-[#6B6D72] mb-2">
              Assigned Seats ({ticket.seats.length})
            </div>
            <div className="divide-y divide-[#ECECE8] border border-[#E4E4E0] rounded-md">
              {ticket.seats.map((s) => (
                <div
                  key={s.label}
                  className="px-4 py-2.5 flex items-center justify-between text-sm"
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono font-semibold text-[#111214]">
                      {s.label}
                    </span>
                    <span className="text-[#5C5E63] text-xs">
                      {s.section} · Row {s.rowLabel}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-[#111214]">
                    {formatCurrency(s.priceCents)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between text-sm border-t border-[#ECECE8] pt-4">
            <div className="text-xs text-[#5C5E63]">
              {ticket.paymentProvider} · <span className="font-mono">{ticket.paymentRef}</span>
            </div>
            <div className="font-mono tabular-nums text-base font-semibold text-[#111214]">
              Paid {formatCurrency(ticket.totalCents)}
            </div>
          </div>

          <div className="bg-[#F7F7F5] border border-[#E4E4E0] rounded-md p-4 flex flex-col items-center">
            <svg
              viewBox="0 0 224 44"
              className="w-full max-w-[260px] h-11 text-[#111214]"
              role="img"
              aria-label={`Verification barcode ${ticket.verificationHash}`}
            >
              {barcodeBars.map((bar, idx) => (
                <rect
                  key={idx}
                  x={bar.x}
                  y={2}
                  width={bar.width}
                  height={40}
                  fill="currentColor"
                />
              ))}
            </svg>
            <div className="mt-2 font-mono text-xs tracking-widest text-[#45474B]">
              {ticket.verificationHash}
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={handleDownloadTextPass}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-[#111214] bg-white border border-[#D4D4CE] rounded-md hover:bg-[#F7F7F5] transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Pass</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#111214] rounded-md hover:bg-[#2A2C30] transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Ticket</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
