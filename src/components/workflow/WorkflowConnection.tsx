
import React from 'react';

interface WorkflowConnectionProps {
  id: string;
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  selected?: boolean;
  onSelect?: (id: string) => void;
}

export const WorkflowConnection: React.FC<WorkflowConnectionProps> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  selected = false,
  onSelect
}) => {
  const handleClick = () => {
    onSelect?.(id);
  };

  // Create unique marker IDs for each connection to avoid conflicts
  const markerId = `arrowhead-${id}`;
  const color = selected ? "#ef4444" : "#3b82f6";

  return (
    <g onClick={handleClick} style={{ cursor: 'pointer' }}>
      <defs>
        <marker
          id={markerId}
          markerWidth="10"
          markerHeight="7"
          refX="9"
          refY="3.5"
          orient="auto"
        >
          <polygon
            points="0 0, 10 3.5, 0 7"
            fill={color}
          />
        </marker>
      </defs>
      <line
        x1={sourceX}
        y1={sourceY}
        x2={targetX}
        y2={targetY}
        stroke={color}
        strokeWidth="3"
        markerEnd={`url(#${markerId})`}
      />
    </g>
  );
};
