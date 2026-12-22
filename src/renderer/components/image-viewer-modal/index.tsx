import { useState, useCallback, useEffect } from 'react';
import { Modal, ModalHeader } from '../ui/Modal';
import { MotionButton } from '../ui/MotionButton';
import { formatFileSize } from '../../utils/image';

interface ImageViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  filename: string;
  dataUrl: string;
  fileSize?: number;
}

export function ImageViewerModal({
  isOpen,
  onClose,
  filename,
  dataUrl,
  fileSize,
}: ImageViewerModalProps) {
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const viewportRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setViewport(entry.contentRect));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const fit = naturalSize && viewport.width && viewport.height
    ? Math.min(1, viewport.width / naturalSize.width, viewport.height / naturalSize.height)
    : 1;
  const zoom = manualZoom ?? fit;

  const handleZoomIn = useCallback(() => {
    setManualZoom((z) => Math.min((z ?? fit) * 1.25, 4));
  }, [fit]);

  const handleZoomOut = useCallback(() => {
    setManualZoom((z) => Math.max((z ?? fit) / 1.25, Math.min(fit, 0.25)));
  }, [fit]);

  const handleResetZoom = useCallback(() => {
    setManualZoom(null);
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === '-') {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === '0') {
        e.preventDefault();
        handleResetZoom();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleZoomIn, handleZoomOut, handleResetZoom]);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="full"
      className="h-full"
      aria-labelledby="image-viewer-title"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Header */}
        <ModalHeader onClose={onClose} id="image-viewer-title">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-surface-2 flex items-center justify-center">
              <svg
                className="w-4 h-4 text-text-muted"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
            </div>
            <div>
              <span className="text-base font-medium text-text-primary">{filename}</span>
              <div className="flex items-center gap-3 text-xs text-text-muted">
                {naturalSize && (
                  <span>{naturalSize.width} x {naturalSize.height}</span>
                )}
                {fileSize ? <span>{formatFileSize(fileSize)}</span> : null}
              </div>
            </div>
          </div>
        </ModalHeader>

        {/* Toolbar */}
        <div className="flex items-center justify-center gap-2 px-4 py-2 border-b border-border-subtle bg-surface-1/50">
          <MotionButton
            variant="secondary"
            onClick={handleZoomOut}
            className="!px-2"
            title="Zoom out (-)"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
            </svg>
          </MotionButton>
          <span className="text-sm text-text-muted w-16 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <MotionButton
            variant="secondary"
            onClick={handleZoomIn}
            className="!px-2"
            title="Zoom in (+)"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
          </MotionButton>
          <div className="w-px h-5 bg-border-default mx-2" />
          <MotionButton
            variant="secondary"
            onClick={handleResetZoom}
            className="text-xs"
            title="Reset zoom (0)"
          >
            Fit
          </MotionButton>
        </div>

        {/* Image container */}
        <div className="min-h-0 flex-1 bg-surface-2 p-4">
          <div ref={viewportRef} className="flex h-full overflow-auto">
            <img
              src={dataUrl}
              alt={filename}
              onLoad={({ currentTarget }) => setNaturalSize({
                width: currentTarget.naturalWidth,
                height: currentTarget.naturalHeight,
              })}
              className="m-auto h-auto max-w-none shrink-0"
              style={{ width: naturalSize && viewport.width ? naturalSize.width * zoom : 0 }}
              draggable={false}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-border-subtle bg-surface-1/50">
          <div className="flex items-center gap-4 text-xs text-text-muted">
            <span className="flex items-center gap-1.5">
              <kbd className="px-1.5 py-0.5 rounded bg-surface-2 text-xxs font-mono">+</kbd>
              <kbd className="px-1.5 py-0.5 rounded bg-surface-2 text-xxs font-mono">-</kbd>
              <span>zoom</span>
            </span>
            <span className="flex items-center gap-1.5">
              <kbd className="px-1.5 py-0.5 rounded bg-surface-2 text-xxs font-mono">0</kbd>
              <span>reset</span>
            </span>
          </div>
          <MotionButton variant="secondary" onClick={onClose}>
            Close
          </MotionButton>
        </div>
      </div>
    </Modal>
  );
}
