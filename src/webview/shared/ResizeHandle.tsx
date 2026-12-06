import React from 'react';

interface Props {
  onMouseDown: (e: React.MouseEvent) => void;
  /** 'vertical' (default) sits between two columns and drags sideways; 'horizontal' sits between two rows and drags up and down. */
  orientation?: 'vertical' | 'horizontal';
}

export function ResizeHandle({ onMouseDown, orientation = 'vertical' }: Props) {
  const horizontal = orientation === 'horizontal';
  return (
    <div
      onMouseDown={onMouseDown}
      style={{
        width: horizontal ? undefined : '4px',
        height: horizontal ? '4px' : undefined,
        flexShrink: 0,
        cursor: horizontal ? 'row-resize' : 'col-resize',
        background: 'transparent',
        position: 'relative',
        zIndex: 10,
        transition: 'background 0.15s',
      }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.background = 'var(--vscode-focusBorder)'; }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
    />
  );
}
