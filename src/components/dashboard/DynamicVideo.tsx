'use client';
import { coordinatesInsideRectangle } from "@/lib/bulkSelection";
import { useBulkLinkStore } from "@/store/bulkLinkStore";
import React, { useState, useRef, useEffect, useCallback, useMemo, useLayoutEffect } from "react";
import Link from "next/link";
import Image from "next/image";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/components/hooks/use-toast";
import { BulkLinkOverlapDialog } from "@/components/dashboard/BulkLinkOverlapDialog";
import { Loader2 } from "lucide-react";
import {
  Play, Pause, SkipBack, SkipForward, Clock, ChevronRight,
  ZoomIn, ZoomOut, Undo, Redo, Target, RefreshCw, Palette, Lightbulb, KeyRound,
} from "lucide-react";
import {
  Stage, Layer, Image as KonvaImage, Text, Circle, Group, Rect, Line,
} from "react-konva";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getObjectData } from "@/lib/api/getObjectData";
import { getFrameRangeData } from "@/lib/api/getFrameRangeData";
import { undoAction, redoAction } from "@/lib/api/undoRedo";
import { getActivityLogs } from "@/lib/api/getActivityLogs";
import { getTimelineData } from "@/lib/api/getTimelineData";
import { getAllUniqueIdsData, getUniqueIdsData, UniqueIdsResponse, UniqueIdObject } from "@/lib/api/getUniqueIdsData";
import { exportTrk } from "@/lib/api/exportTrk";
import {
  getTrajectoryClipSuggestions,
  TrajectoryClipSuggestion,
} from "@/lib/api/getTrajectoryClipSuggestions";
import { getTrajectoryGaps, TrajectoryGap } from "@/lib/api/getTrajectoryGaps";
import {
  getTrajectoryLengths,
  TrajectoryLengthOrdering,
} from "@/lib/api/getTrajectoryLengths";
import { getNextBreak, NextBreakError } from "@/lib/api/getNextBreak";
import {
  SYSTEM_GUIDE_STEP_EVENT,
  type SystemGuideStepEventDetail,
} from "@/features/system-guide/events";
import {
  getTrajectoryLinkingSuggestions,
  TrajectoryLinkingSuggestion,
} from "@/lib/api/getTrajectoryLinkingSuggestions";
import { getBulkLinkCandidates } from "@/lib/api/getBulkLinkCandidates";
import { interpolateTrajectory } from "@/lib/api/interpolateTrajectory";
import { interpolateAllTrajectories } from "@/lib/api/interpolateAllTrajectories";
import { recalculateConfusion } from "@/lib/api/recalculateConfusion";
import { getConfusionStatus } from "@/lib/api/getConfusionStatus";
import {
  getCoordinateDistance,
  NEXT_LINK_MAX_DISTANCE_PX,
  NEXT_LINK_START_THRESHOLD_FRAMES,
} from "@/lib/trajectoryLinking";
import { getObjectColor as getSharedObjectColor } from "@/lib/objectColors";
import { isEditableTarget } from "@/utils/isEditableTarget";
import { Annotation, TrajectoryFrame, TrajectoryMap, SelectedObjectProps } from "@/types";
import {
  LineChart, Line as RechartsLine, XAxis, YAxis, CartesianGrid, ResponsiveContainer,
  ReferenceArea, ReferenceLine,
} from "recharts";

type DynamicVideoProps = SelectedObjectProps & {
  clipStartFrame: number | null;
  clipEndFrame: number | null;
  setClipStartFrame: React.Dispatch<React.SetStateAction<number | null>>;
  setClipEndFrame: React.Dispatch<React.SetStateAction<number | null>>;
};

const MIN_PLAYBACK_RATE = 0.1;
const MAX_PLAYBACK_RATE = 16;
const PLAYBACK_RATE_PRESETS = [0.1, 0.25, 0.5, 1, 2, 4, 8, 16];
const DEFAULT_TIMELINE_HEIGHT = 176;
const MIN_TIMELINE_HEIGHT = 140;
const MIN_VIDEO_HEIGHT = 180;

// Keep normal speed centered while retaining logarithmic control on each side.
const playbackRateToSliderPosition = (rate: number) => {
  const clampedRate = Math.min(Math.max(rate, MIN_PLAYBACK_RATE), MAX_PLAYBACK_RATE);
  if (clampedRate <= 1) {
    return 50 * (Math.log(clampedRate / MIN_PLAYBACK_RATE) / Math.log(1 / MIN_PLAYBACK_RATE));
  }
  return 50 + 50 * (Math.log(clampedRate) / Math.log(MAX_PLAYBACK_RATE));
};

const sliderPositionToPlaybackRate = (position: number) => {
  const clampedPosition = Math.min(Math.max(position, 0), 100);
  const nearbyPreset = PLAYBACK_RATE_PRESETS.find(
    rate => Math.abs(playbackRateToSliderPosition(rate) - clampedPosition) <= 1.5
  );
  if (nearbyPreset !== undefined) return nearbyPreset;
  const rate = clampedPosition <= 50
    ? MIN_PLAYBACK_RATE * Math.pow(1 / MIN_PLAYBACK_RATE, clampedPosition / 50)
    : Math.pow(MAX_PLAYBACK_RATE, (clampedPosition - 50) / 50);
  return Math.round(rate * 100) / 100;
};

const formatFps = (value: number) => Number(value.toFixed(2)).toString();

const getAdaptiveFrameTicks = (minFrame: number, maxFrame: number, maxTicks = 12) => {
  const span = Math.max(1, maxFrame - minFrame);
  const stepCandidates = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 25000, 50000];
  const targetStep = span / maxTicks;
  const step = stepCandidates.find(candidate => candidate >= targetStep) ?? stepCandidates[stepCandidates.length - 1];
  const start = Math.ceil(minFrame / step) * step;
  const end = Math.floor(maxFrame / step) * step;
  const ticks: number[] = [];

  for (let frame = start; frame <= end; frame += step) {
    ticks.push(frame);
  }

  if (ticks.length === 0) {
    return [Math.round(minFrame), Math.round(maxFrame)];
  }

  if (!ticks.includes(Math.round(minFrame))) ticks.unshift(Math.round(minFrame));
  if (!ticks.includes(Math.round(maxFrame))) ticks.push(Math.round(maxFrame));

  return ticks;
};

// ==================== SHARED FRAME MAPPING (UNCLAMPED) ====================
function useFrameMapping(
  containerWidth: number,
  currentFrame: number,
  halfWindow: number,
  leftPadding = 30,
  rightPadding = 30
) {
  const minFrame = currentFrame - halfWindow;
  const maxFrame = currentFrame + halfWindow;
  const plotWidth = Math.max(1, containerWidth - leftPadding - rightPadding);

  const frameToX = useCallback(
    (frame: number) => {
      const frac = (frame - minFrame) / (maxFrame - minFrame);
      const clampedFrac = Math.min(Math.max(frac, 0), 1);
      return leftPadding + clampedFrac * plotWidth;
    },
    [minFrame, maxFrame, plotWidth, leftPadding]
  );

  const xToFrame = useCallback(
    (x: number) => {
      const clampedX = Math.min(Math.max(x, leftPadding), leftPadding + plotWidth);
      const frac = (clampedX - leftPadding) / plotWidth;
      return minFrame + frac * (maxFrame - minFrame);
    },
    [minFrame, maxFrame, plotWidth, leftPadding]
  );

  return { frameToX, xToFrame, minFrame, maxFrame, plotWidth };
}

// ==================== OBJECT RANGES TIMELINE (USES SHARED MAPPING) ====================
const ObjectRangesTimeline = ({
  objects,
  currentFrame,
  onSeek,
  getObjectColor,
  totalFrames,
  halfWindow,
  onWindowChange,
  windowInput,
  setWindowInput,
  showControls = true,
  showXAxisLabels = true,
  compact = false,
  frameToX,
  minFrame,
  maxFrame,
  plotWidth,
  leftPadding,
  rightPadding,
}: {
  objects: { id: number; start_frame: number; end_frame: number }[];
  currentFrame: number;
  onSeek: (frame: number) => void;
  getObjectColor: (id: number) => string;
  totalFrames: number;
  halfWindow: number;
  onWindowChange: (newHalfWindow: number) => void;
  windowInput: string;
  setWindowInput: (val: string) => void;
  showControls?: boolean;
  showXAxisLabels?: boolean;
  compact?: boolean;
  frameToX: (frame: number) => number;
  minFrame: number;
  maxFrame: number;
  plotWidth: number;
  leftPadding: number;
  rightPadding: number;
}) => {
  const chartHeight = compact ? 30 : 60;
  const padding = compact
    ? { left: leftPadding, right: rightPadding, top: 2, bottom: 4 }
    : { left: leftPadding, right: rightPadding, top: 5, bottom: 15 };

  const filteredObjects = useMemo(() => {
    return objects.filter(obj =>
      obj.start_frame <= maxFrame && obj.end_frame >= minFrame
    );
  }, [objects, minFrame, maxFrame]);

  const markerY = padding.top + chartHeight / 2;

  const handlePointClick = (frame: number) => onSeek(frame);

  if (filteredObjects.length === 0) {
    if (compact) {
      return (
        <div className="bg-slate-900 rounded-md p-1 text-xs text-gray-500 text-center h-full flex items-center justify-center w-full">
          No object ranges in window
        </div>
      );
    }
    return (
      <div className="bg-white/90 backdrop-blur-md border border-slate-200 shadow-xl rounded-2xl p-2 text-sm w-full">
        No object start/end markers in the visible window (frames {Math.round(minFrame)}–{Math.round(maxFrame)}).
        Total objects: {objects.length}. Try increasing the window size.
      </div>
    );
  }

  return (
    <div className={compact ? "relative bg-slate-900 rounded-md h-full w-full" : "bg-slate-900 border border-slate-700 rounded-xl p-2 w-full"}>
      {showControls && (
        <div className="flex justify-between items-center mb-2 flex-wrap gap-2">
          <span className="text-xs text-gray-300">Start/End Timeline:</span>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1">
              <span className="text-xs text-gray-400">Visible frames:</span>
              <input
                type="number"
                min="10"
                max={totalFrames}
                step="10"
                value={windowInput}
                onChange={(e) => setWindowInput(e.target.value)}
                className="w-20 h-7 bg-gray-800 text-white text-xs rounded-md px-2 border border-gray-600"
              />
              <button
                onClick={() => {
                  let newVal = parseInt(windowInput, 10);
                  if (isNaN(newVal) || newVal < 10) newVal = 500;
                  newVal = Math.min(Math.max(newVal, 10), totalFrames);
                  onWindowChange(Math.floor(newVal / 2));
                  setWindowInput(newVal.toString());
                }}
                className="bg-blue-600 hover:bg-blue-700 text-white text-xs px-2 py-1 rounded-md transition-colors"
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="w-full h-full">
        <svg
          viewBox={`0 0 ${plotWidth + padding.left + padding.right} ${chartHeight + padding.top + padding.bottom}`}
          preserveAspectRatio="none"
          style={{ display: "block", width: "100%", height: "100%" }}
        >
          <rect x={0} y={0} width="100%" height="100%" fill="#1f2937" rx={compact ? "0" : "4"} />
          <line x1={padding.left} y1={markerY} x2={padding.left + plotWidth} y2={markerY} stroke="#374151" strokeWidth="0.5" strokeDasharray="4 2" />
          <line x1={padding.left} y1={padding.top + chartHeight} x2={padding.left + plotWidth} y2={padding.top + chartHeight} stroke="#6b7280" strokeWidth="1" />
          {showXAxisLabels && (() => {
            const step = Math.max(1, Math.floor((maxFrame - minFrame) / 10));
            const labels = [];
            for (let f = minFrame; f <= maxFrame; f += step) {
              const x = frameToX(f);
              labels.push(
                <text
                  key={`label-${f}`}
                  x={x}
                  y={padding.top + chartHeight + 12}
                  fill="#9ca3af"
                  fontSize="8"
                  textAnchor="middle"
                >
                  {Math.round(f)}
                </text>
              );
            }
            return labels;
          })()}
          {filteredObjects.map(obj => {
            const color = getObjectColor(obj.id);
            const showStart = obj.start_frame >= minFrame && obj.start_frame <= maxFrame;
            const showEnd = obj.end_frame >= minFrame && obj.end_frame <= maxFrame;
            const startX = frameToX(obj.start_frame);
            const endX = frameToX(obj.end_frame);

            return (
              <g key={obj.id}>
                {showStart && (
                  <line
                    x1={startX}
                    y1={padding.top}
                    x2={startX}
                    y2={markerY}
                    stroke={color}
                    strokeWidth="2"
                    style={{ cursor: "pointer" }}
                    onClick={() => handlePointClick(obj.start_frame)}
                  >
                    <title>Object {obj.id} - Start frame: {obj.start_frame}</title>
                  </line>
                )}
                {showEnd && (
                  <line
                    x1={endX}
                    y1={markerY}
                    x2={endX}
                    y2={padding.top + chartHeight}
                    stroke={color}
                    strokeWidth="2"
                    style={{ cursor: "pointer" }}
                    onClick={() => handlePointClick(obj.end_frame)}
                  >
                    <title>Object {obj.id} - End frame: {obj.end_frame}</title>
                  </line>
                )}
              </g>
            );
          })}
          {/* Keep the current-frame playhead visible over boundary markers. */}
          <line
            x1={frameToX(currentFrame)}
            y1={compact ? 0 : padding.top}
            x2={frameToX(currentFrame)}
            y2={padding.top + chartHeight + (compact ? padding.bottom : 0)}
            stroke="#ff3333"
            strokeWidth={compact ? 2 : 1.5}
            pointerEvents="none"
          />
        </svg>
      </div>
    </div>
  );
};

// ==================== MAIN COMPONENT ====================
export default function DynamicVideo({
  selectedObjects,
  setSelectedObjects,
  clipStartFrame,
  clipEndFrame,
  setClipStartFrame,
  setClipEndFrame,
}: DynamicVideoProps) {
  const bulkSelection = useBulkLinkStore();
  const queryClient = useQueryClient(); // for invalidating queries

  // All state and refs
  const [mounted, setMounted] = useState(false);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [projectId, setProjectId] = useState<number | null>(null);
  const [fps, setFps] = useState(30);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [selectedFrameIndex, setSelectedFrameIndex] = useState<number | null>(null);
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [videoWidth, setVideoWidth] = useState<number | null>(null);
  const [videoHeight, setVideoHeight] = useState<number | null>(null);
  const [playbackRate, setPlaybackRate] = useState(1);

  const [annotationMap, setAnnotationMap] = useState<Map<string, Annotation>>(new Map());
  const [annotationsReady, setAnnotationsReady] = useState(false);
  const [isLoadingAnnotations, setIsLoadingAnnotations] = useState(true);
  // The saved bulk-operation rectangle is held in stage/content coordinates, so it
  // remains aligned with annotations while the video plays, zooms, or pans.
  const [bulkSelectionRect, setBulkSelectionRect] = useState<{
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  } | null>(null);
  const savedBulkRectangleRef = useRef<typeof bulkSelectionRect>(null);
  const bulkSelectionRectRef = useRef<{
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  } | null>(null);

  const isFrameStepRef = useRef(false);
  const isFrameStepSequenceRef = useRef(false);
  const frameStepTimerRef = useRef<NodeJS.Timeout | null>(null);

  const isSeekingRef = useRef(false);
  const pendingFrameRef = useRef<number | null>(null);
  const [pendingFrameVisual, setPendingFrameVisual] = useState<number | null>(null);

  const [currentFrame, setCurrentFrame] = useState(0);
  const currentDisplayFrameRef = useRef<number>(0);

  const sliderTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const breakNavigationHistoryRef = useRef<number[]>([]);
  const breakNavigationObjectRef = useRef<number | null>(null);
  const activeBreakRef = useRef<{
    selectedObjectId: number;
    breakStart: number;
    breakEnd: number;
  } | null>(null);
  const isBreakNavigationPendingRef = useRef(false);
  const suggestionRequestIdRef = useRef(0);
  const [linkingSuggestions, setLinkingSuggestions] = useState<{
    selectedObjectId: number;
    breakStart: number;
    breakEnd: number;
    items: TrajectoryLinkingSuggestion[];
  } | null>(null);
  const [areLinkingSuggestionsLoading, setAreLinkingSuggestionsLoading] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(true);

  const stableFpsRef = useRef<number>(40);
  const originalFpsLoadedRef = useRef<boolean>(false);

  const [stageScale, setStageScale] = useState({ x: 1, y: 1 });
  const [stagePos, setStagePos] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isPanMode, setIsPanMode] = useState(false);
  const [currentZoom, setCurrentZoom] = useState<number>(1);
  const viewStateLoadedRef = useRef(false);

  const focusedAnimalFrameRef = useRef<number | null>(null);
  const pendingConfusionPanRef = useRef<{ frame: number; objectId: number } | null>(null);

  const [zoomIndicatorVisible, setZoomIndicatorVisible] = useState(false);
  const zoomIndicatorTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const [bboxScale, setBboxScale] = useState(1);

  const [skeletonGraph, setSkeletonGraph] = useState<[number, number][]>([]);
  const [showSkeleton, setShowSkeleton] = useState(true);

  const [autoInterpolation, setAutoInterpolation] = useState(false);
  const [isAutoInterpolationPreferenceLoaded, setIsAutoInterpolationPreferenceLoaded] = useState(false);

  useEffect(() => {
    setAutoInterpolation(sessionStorage.getItem("autoInterpolation") === "true");
    setIsAutoInterpolationPreferenceLoaded(true);
  }, []);

  useEffect(() => {
    if (!isAutoInterpolationPreferenceLoaded) return;
    sessionStorage.setItem("autoInterpolation", String(autoInterpolation));
  }, [autoInterpolation, isAutoInterpolationPreferenceLoaded]);

  useEffect(() => {
    if (!mounted) return;
    const stored = sessionStorage.getItem("skeleton_graph");
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) setSkeletonGraph(parsed);
      } catch (e) {
        console.warn("Failed to parse skeleton_graph", e);
      }
    }
  }, [mounted]);

  const showZoomIndicator = useCallback(() => {
    setZoomIndicatorVisible(true);
    if (zoomIndicatorTimeoutRef.current) clearTimeout(zoomIndicatorTimeoutRef.current);
    zoomIndicatorTimeoutRef.current = setTimeout(() => {
      setZoomIndicatorVisible(false);
    }, 2000);
  }, []);

  const stageRef = useRef<any>(null);
  const layerRef = useRef<any>(null);
  const lastMousePosRef = useRef({ x: 0, y: 0 });

  const { toast } = useToast();
  const safeToast = useCallback((...args: Parameters<typeof toast>) => {
    setTimeout(() => toast(...args), 0);
  }, [toast]);
  const [isFillingTrajectoryGaps, setIsFillingTrajectoryGaps] = useState(false);
  const [isFillingAllTrajectoriesGaps, setIsFillingAllTrajectoriesGaps] = useState(false);
  const isFillingSingleGapRef = useRef(false);
  const isFillingAllGapsRef = useRef(false);

  const fillSelectedTrajectoryGaps = useCallback(async () => {
    if (
      isFillingSingleGapRef.current ||
      isFillingAllGapsRef.current ||
      isFillingTrajectoryGaps ||
      isFillingAllTrajectoriesGaps
    ) {
      return;
    }
    const selected = selectedObjects.length === 1 ? selectedObjects[0] : null;
    if (!selected || !projectId) {
      safeToast({ title: "Select one trajectory", description: "Select an object before filling trajectory gaps.", variant: "destructive", duration: 2000 });
      return;
    }

    isFillingSingleGapRef.current = true;
    setIsFillingTrajectoryGaps(true);
    safeToast({ title: "Filling trajectory gaps...", duration: 10000, className: "text-black" });
    try {
      const response = await interpolateTrajectory(Number(projectId), {
        object_id: selected.object_id,
        start_frame: selected.start_frame,
        end_frame: selected.end_frame ?? selected.start_frame,
      });
      if (response?.data?.interpolation_required === false) {
        safeToast({ title: "Interpolation", description: "No missing frames found in the selected trajectory.", duration: 2500 });
      } else {
        safeToast({ title: "Success", description: "Trajectory gaps filled successfully.", duration: 2000, className: "text-green-600" });
        window.dispatchEvent(new CustomEvent("operationComplete", { detail: { frameId: currentDisplayFrameRef.current } }));
      }
    } catch (error) {
      safeToast({ title: "Interpolation failed", description: error instanceof Error ? error.message : "Unable to fill trajectory gaps.", variant: "destructive", duration: 2500 });
    } finally {
      isFillingSingleGapRef.current = false;
      setIsFillingTrajectoryGaps(false);
    }
  }, [currentDisplayFrameRef, isFillingAllTrajectoriesGaps, isFillingTrajectoryGaps, projectId, safeToast, selectedObjects]);

  const fillAllTrajectoriesGaps = useCallback(async () => {
    if (
      !projectId ||
      isFillingAllGapsRef.current ||
      isFillingSingleGapRef.current ||
      isFillingTrajectoryGaps ||
      isFillingAllTrajectoriesGaps
    ) {
      return;
    }

    isFillingAllGapsRef.current = true;
    setIsFillingAllTrajectoriesGaps(true);
    safeToast({ title: "Filling all trajectory gaps...", duration: 10000, className: "text-black" });
    try {
      const response = await interpolateAllTrajectories(Number(projectId));
      const {
        total_gaps_filled,
        total_trajectories_modified,
        total_frames_created,
        total_trajectories_found,
        skipped,
      } = response.data;
      const skippedCount = skipped?.length ?? 0;

      if (total_frames_created === 0) {
        safeToast({
          title: skippedCount > 0 ? "Interpolation Complete (With Skipped Gaps)" : "Interpolation Complete",
          description:
            skippedCount > 0
              ? `No frames created. Skipped ${skippedCount} incompatible or incomplete gap(s) across ${total_trajectories_found} trajectories.`
              : `No missing frames found across ${total_trajectories_found} trajectories.`,
          duration: 3500,
        });
      } else {
        safeToast({
          title: skippedCount > 0 ? "Trajectories Updated (With Skipped Gaps)" : "All Trajectories Updated",
          description:
            skippedCount > 0
              ? `Filled ${total_gaps_filled} gaps across ${total_trajectories_modified} trajectories (${total_frames_created} frames created). Skipped ${skippedCount} gap(s).`
              : `Filled ${total_gaps_filled} gaps across ${total_trajectories_modified} trajectories (${total_frames_created} frames created).`,
          duration: 3500,
          className: skippedCount > 0 ? "text-amber-700" : "text-green-600",
        });
        window.dispatchEvent(
          new CustomEvent("operationComplete", {
            detail: { frameId: currentDisplayFrameRef.current },
          }),
        );
      }
    } catch (error) {
      safeToast({
        title: "Batch interpolation failed",
        description: error instanceof Error ? error.message : "Unable to fill gaps for all trajectories.",
        variant: "destructive",
        duration: 3000,
      });
    } finally {
      isFillingAllGapsRef.current = false;
      setIsFillingAllTrajectoriesGaps(false);
    }
  }, [currentDisplayFrameRef, isFillingAllTrajectoriesGaps, isFillingTrajectoryGaps, projectId, safeToast]);

  const [clipSuggestions, setClipSuggestions] = useState<TrajectoryClipSuggestion[]>([]);
  const [areClipSuggestionsLoading, setAreClipSuggestionsLoading] = useState(false);
  const [trajectoryGaps, setTrajectoryGaps] = useState<TrajectoryGap[]>([]);
  const [areTrajectoryGapsLoading, setAreTrajectoryGapsLoading] = useState(false);
  const [activeTrajectoryGap, setActiveTrajectoryGap] = useState<TrajectoryGap | null>(null);
  const trajectoryGapIndexRef = useRef(0);

  useEffect(() => {
    const selected = selectedObjects.length === 1 ? selectedObjects[0] : null;
    trajectoryGapIndexRef.current = 0;
    setActiveTrajectoryGap(null);
    if (!projectId || !selected) {
      setTrajectoryGaps([]);
      setAreTrajectoryGapsLoading(false);
      return;
    }

    const controller = new AbortController();
    setTrajectoryGaps([]);
    setAreTrajectoryGapsLoading(true);
    getTrajectoryGaps(projectId, selected.object_id, {
      minGap: 2,
      limit: 20,
      signal: controller.signal,
    })
      .then(data => {
        if (!controller.signal.aborted) {
          setTrajectoryGaps([...data.gaps].sort((a, b) => b.gap - a.gap));
        }
      })
      .catch((error: Error) => {
        if (controller.signal.aborted || error.name === "AbortError") return;
        setTrajectoryGaps([]);
        safeToast({
          title: "Could not load trajectory gaps",
          description: error.message,
          variant: "destructive",
          duration: 1800,
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) setAreTrajectoryGapsLoading(false);
      });

    return () => controller.abort();
  }, [projectId, safeToast, selectedObjects]);

  useEffect(() => {
    const selected = selectedObjects.length === 1 ? selectedObjects[0] : null;
    if (
      !projectId ||
      !selected ||
      selected.start_frame === undefined ||
      selected.end_frame === undefined
    ) {
      setClipSuggestions([]);
      setAreClipSuggestionsLoading(false);
      return;
    }

    const controller = new AbortController();
    setClipSuggestions([]);
    setAreClipSuggestionsLoading(true);
    getTrajectoryClipSuggestions(projectId, {
      object_id: selected.object_id,
      start_frame: selected.start_frame,
      end_frame: selected.end_frame,
      limit: 5,
    }, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setClipSuggestions(data.suggestions.slice(0, 5));
      })
      .catch((error: Error) => {
        if (controller.signal.aborted || error.name === "AbortError") return;
        setClipSuggestions([]);
        safeToast({
          title: "Could not load clip suggestions",
          description: error.message,
          variant: "destructive",
          duration: 1800,
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) setAreClipSuggestionsLoading(false);
      });

    return () => controller.abort();
  }, [projectId, safeToast, selectedObjects]);

  const [autoPanEnabled, setAutoPanEnabled] = useState(true);

  const [trajectoryMap, setTrajectoryMap] = useState<TrajectoryMap>(new Map());
  const trajectoriesRef = useRef<TrajectoryMap>(new Map());
  const [showTrajectory, setShowTrajectory] = useState(true);

  const [frameInput, setFrameInput] = useState("");
  const [showSpeed, setShowSpeed] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState(null);
  const [isExporting, setIsExporting] = useState(false);
  const [trkVersion, setTrkVersion] = useState(null);
  const [initialLoadComplete, setInitialLoadComplete] = useState(false);

  const loadedRangesListRef = useRef<{ start: number; end: number }[]>([]);
  const pendingRangesRef = useRef<Set<string>>(new Set());
  const loadedRangesKeyRef = useRef<Set<string>>(new Set());

  const [uniqueIdsData, setUniqueIdsData] = useState<UniqueIdsResponse | null>(null);
  const [markerRanges, setMarkerRanges] = useState<UniqueIdsResponse | null>(null);
  const [isLoadingUnique, setIsLoadingUnique] = useState(false);
  const pendingEndMatchObjectRef = useRef<number | null>(null);
  const nextFrameLinkMatchesRef = useRef<{
    sourceObjectId: number;
    matches: UniqueIdObject[];
  } | null>(null);
  const bulkCandidateRequestRef = useRef<string | null>(null);
  const bulkDeleteScanKeyRef = useRef<string | null>(null);
  const uniqueIdsAbortRef = useRef<AbortController | null>(null);
  const loadedUniqueRangesRef = useRef<{ start: number; end: number }[]>([]);
  const pendingUniqueRangesRef = useRef<Set<string>>(new Set());
  const uniqueDataCacheRef = useRef<Map<string, any[]>>(new Map());
  const uniqueIdsNextRequestAtRef = useRef(0);
  const isBulkSelectionActive = bulkSelection.active && bulkSelection.projectId === Number(projectId);
  const isBulkLinkActive = isBulkSelectionActive && bulkSelection.mode === 'link';
  const [bulkOverlapDialog, setBulkOverlapDialog] = useState<string | null>(null);

  useEffect(() => {
    if (!projectId) {
      setMarkerRanges(null);
      return;
    }
    const controller = new AbortController();
    getAllUniqueIdsData(Number(projectId), controller.signal)
      .then(setMarkerRanges)
      .catch(error => {
        if (!controller.signal.aborted) console.error("[Marker ranges] Fetch error:", error);
      });
    return () => controller.abort();
  }, [projectId]);

  useEffect(() => {
    if (!isBulkLinkActive || !bulkSelection.error?.toLowerCase().includes('overlap')) return;
    video?.pause();
    setIsPlaying(false);
    setBulkOverlapDialog(bulkSelection.error);
  }, [bulkSelection.error, isBulkLinkActive, video]);

  useEffect(() => {
    // Starting, switching, or cancelling clears the previous selection area.
    bulkSelectionRectRef.current = null;
    savedBulkRectangleRef.current = null;
    setBulkSelectionRect(null);
  }, [bulkSelection.active, bulkSelection.projectId, bulkSelection.mode]);

  const linkSuggestionSource = isBulkSelectionActive
    ? undefined
    : selectedObjects.length === 1 ? selectedObjects[0] : undefined;
  const nextFrameLinkMatches = useMemo(() => {
    const selected = linkSuggestionSource;
    if (!selected) return [];
    const selectedEnd = selected.end_frame ?? selected.start_frame;
    if (selectedEnd === undefined) return [];
    const windowStart = selectedEnd + 1;
    const windowEnd = selectedEnd + NEXT_LINK_START_THRESHOLD_FRAMES;
    const source = uniqueIdsData?.data?.objects.find(object => object.id === selected.object_id);
    if (!source?.end_coordinate) return [];
    return (uniqueIdsData?.data?.objects ?? [])
      .map(object => ({
        ...object,
        linkDistance: getCoordinateDistance(source.end_coordinate, object.start_coordinate),
      }))
      .filter(object =>
        object.id !== selected.object_id &&
        (!isBulkLinkActive || !bulkSelection.selectionOrder.includes(object.id)) &&
        object.start_frame >= windowStart &&
        object.start_frame <= windowEnd &&
        object.linkDistance !== null &&
        object.linkDistance <= NEXT_LINK_MAX_DISTANCE_PX
      )
      .sort((a, b) =>
        a.start_frame - b.start_frame ||
        (a.linkDistance ?? Infinity) - (b.linkDistance ?? Infinity) ||
        a.id - b.id
      )
      .slice(0, 5);
  }, [linkSuggestionSource, isBulkLinkActive, bulkSelection.selectionOrder, uniqueIdsData]);

  useEffect(() => {
    if (!isBulkLinkActive || !projectId || bulkSelection.busy || linkSuggestionSource?.end_frame === undefined) {
      if (!isBulkLinkActive) bulkCandidateRequestRef.current = null;
      return;
    }
    const source = linkSuggestionSource;
    // Once the parent is selected, load possible continuations immediately.
    // Promotion still requires the parent to have ended and the candidate to
    // be inside the rectangle.
    // Keep the bulk-link preview responsive even when the ranked candidate
    // request is slow or unavailable. These matches are already loaded for
    // the video overlay, so show their IDs/ranges in the yellow queue now.
    if (nextFrameLinkMatches.length > 0) {
      useBulkLinkStore.getState().queueCandidates(nextFrameLinkMatches.map(candidate => ({
        object_id: candidate.id,
        start_frame: candidate.start_frame,
        end_frame: candidate.end_frame,
      })));
    }
    if (currentFrame < (source.start_frame ?? 0)) return;
    const requestKey = `${source.object_id}:${source.start_frame}:${source.end_frame}:${currentFrame < source.end_frame ? 'prefetch' : 'promote'}`;
    if (bulkCandidateRequestRef.current === requestKey) return;
    bulkCandidateRequestRef.current = requestKey;
    void getBulkLinkCandidates(projectId, {
      source_object_id: source.object_id,
      source_end_frame: source.end_frame,
      search_start_frame: source.end_frame + 1,
      search_end_frame: source.end_frame + 20,
      limit: 5,
    }).then(candidates => {
      const state = useBulkLinkStore.getState();
      state.queueCandidates(candidates.map(candidate => ({
        object_id: candidate.object_id,
        start_frame: candidate.start_frame,
        end_frame: candidate.end_frame,
      })));
      if (currentFrame < source.end_frame) {
        return;
      }
      const best = candidates.find(candidate => {
        if (candidate.start_frame < source.end_frame + 1) return false;
        const rectangle = useBulkLinkStore.getState().rectangle;
        if (!rectangle) return true;
        const annotation = Array.from(annotationMap.values()).find(item =>
          item.object_id === candidate.object_id && item.frame_id === currentFrame && item.coordinates.length > 0
        );
        return Boolean(annotation?.coordinates.every(([x, y]) =>
          x >= rectangle.left && x <= rectangle.right && y >= rectangle.top && y <= rectangle.bottom
        ));
      });
      if (!best) {
        return;
      }
      const rectangle = useBulkLinkStore.getState().rectangle;
      if (rectangle) {
        const annotation = Array.from(annotationMap.values()).find(item =>
          item.object_id === best.object_id && item.frame_id === currentFrame && item.coordinates.length > 0
        );
        const inside = annotation?.coordinates.every(([x, y]) =>
          x >= rectangle.left && x <= rectangle.right && y >= rectangle.top && y <= rectangle.bottom
        );
        if (!inside) {
          // Keep looking as playback advances; the candidate may enter the
          // rectangle on a later frame.
          bulkCandidateRequestRef.current = null;
          return;
        }
      }
      const knownIds = new Set([
        ...state.candidates.map(object => object.object_id),
        ...state.objects.map(object => object.object_id),
        ...state.pending,
      ]);
      if (!knownIds.has(best.object_id)) {
        // The backend has ranked this as the continuation; the store still
        // verifies the complete trajectory against the saved rectangle.
        // This is an automatic continuation, so keep rectangle containment
        // enforced. Only the user's explicit parent click uses the manual
        // exception in the store.
        void state.select(projectId, best.object_id, best.start_frame, "rectangle");
      }
    }).catch(() => {
      // If the backend is temporarily unavailable, use only the frontend
      // candidate that starts after this segment ends. Never link an earlier
      // range back into the chain.
      const fallback = nextFrameLinkMatches.find(candidate => candidate.start_frame >= source.end_frame + 1);
      if (!fallback) {
        return;
      }
      const state = useBulkLinkStore.getState();
      const knownIds = new Set([...state.candidates, ...state.objects].map(object => object.object_id));
      if (!knownIds.has(fallback.id) && !state.pending.includes(fallback.id)) {
        void state.select(projectId, fallback.id, fallback.start_frame, "rectangle");
      }
    });
  }, [annotationMap, bulkSelection.busy, currentFrame, isBulkLinkActive, linkSuggestionSource, nextFrameLinkMatches, projectId]);

  useEffect(() => {
    if (!isBulkSelectionActive && selectedObjects.length === 1 && nextFrameLinkMatches.length > 0) {
      nextFrameLinkMatchesRef.current = {
        sourceObjectId: selectedObjects[0].object_id,
        matches: nextFrameLinkMatches,
      };
    }
  }, [isBulkSelectionActive, nextFrameLinkMatches, selectedObjects]);

  const visibleNextFrameLinkMatches = nextFrameLinkMatches.length > 0
    ? nextFrameLinkMatches
    : !isBulkSelectionActive && selectedObjects.length === 2 &&
        nextFrameLinkMatchesRef.current?.sourceObjectId === selectedObjects[0].object_id &&
        nextFrameLinkMatchesRef.current.matches.some(match => match.id === selectedObjects[1].object_id)
      ? nextFrameLinkMatchesRef.current.matches
      : [];

  useEffect(() => {
    if (isBulkSelectionActive) {
      pendingEndMatchObjectRef.current = null;
      return;
    }
    const selected = selectedObjects[0];
    const candidate = nextFrameLinkMatches[0];
    if (
      pendingEndMatchObjectRef.current === null ||
      selectedObjects.length !== 1 ||
      selected?.object_id !== pendingEndMatchObjectRef.current ||
      !candidate
    ) return;

    pendingEndMatchObjectRef.current = null;
    setSelectedObjects([
      selected,
      {
        object_id: candidate.id,
        frame_id: candidate.start_frame,
        start_frame: candidate.start_frame,
        end_frame: candidate.end_frame,
      },
    ]);
    safeToast({
      title: `Object ${candidate.id} selected for linking`,
      description: `Top next match · starts at frame ${candidate.start_frame}`,
      duration: 1800,
    });
  }, [isBulkSelectionActive, nextFrameLinkMatches, safeToast, selectedObjects, setSelectedObjects]);

  const [timelinePoints, setTimelinePoints] = useState<Array<{ frame: number; x: number; y: number; objectId: number }>>([]);
  const timelineAbortRef = useRef<AbortController | null>(null);
  const timelineRangeRef = useRef<{ start: number; end: number; key: string } | null>(null);
  const [coordinateMode, setCoordinateMode] = useState<"x" | "y" | "xy" | "skeleton-x" | "skeleton-y" | "skeleton-xy" | "all-speed">("x");
  const isSkeletonCoordinateMode = coordinateMode.startsWith("skeleton-") || coordinateMode === "all-speed";
  const [skeletonTimelinePoints, setSkeletonTimelinePoints] = useState<Array<{
    frame: number;
    objectId: number;
    coordinates: [number, number][];
  }>>([]);
  const [isSkeletonTimelineLoading, setIsSkeletonTimelineLoading] = useState(false);
  const skeletonTimelineAbortRef = useRef<AbortController | null>(null);
  const skeletonTimelineRangeRef = useRef<{ start: number; end: number; objectIds: string } | null>(null);
  const timelineContainerRef = useRef<HTMLDivElement>(null);
  const [timelineContainer, setTimelineContainer] = useState<HTMLDivElement | null>(null);
  const attachTimelineContainer = useCallback((node: HTMLDivElement | null) => {
    timelineContainerRef.current = node;
    setTimelineContainer(node);
  }, []);
  const [isChartDragging, setIsChartDragging] = useState(false);

  const [hoverFrame, setHoverFrame] = useState<number | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);

  const [halfWindow, setHalfWindow] = useState(250);
  const [totalVisibleInput, setTotalVisibleInput] = useState("500");

  useEffect(() => {
    if (!mounted || !projectId || viewStateLoadedRef.current) return;
    const rawState = sessionStorage.getItem(`video-view-state-${projectId}`);
    if (rawState) {
      try {
        const saved = JSON.parse(rawState) as {
          frame?: number;
          zoom?: number;
          pan?: { x: number; y: number };
          visibleFrames?: number;
        };
        const savedFrame = Number.isFinite(saved.frame) ? Math.max(0, Math.trunc(saved.frame as number)) : null;
        const savedVisibleFrames = Number.isFinite(saved.visibleFrames) ? Math.max(10, Math.trunc(saved.visibleFrames as number)) : null;
        if (savedFrame !== null) {
          currentDisplayFrameRef.current = savedFrame;
          setCurrentFrame(savedFrame);
          sessionStorage.setItem("frameId", String(savedFrame));
        }
        if (Number.isFinite(saved.zoom)) {
          const zoom = Math.min(10, Math.max(1, saved.zoom as number));
          setCurrentZoom(zoom);
          setStageScale({ x: zoom, y: zoom });
        }
        if (saved.pan && Number.isFinite(saved.pan.x) && Number.isFinite(saved.pan.y)) {
          setStagePos({ x: saved.pan.x, y: saved.pan.y });
        }
        if (savedVisibleFrames !== null) {
          setHalfWindow(Math.floor(savedVisibleFrames / 2));
          setTotalVisibleInput(String(savedVisibleFrames));
        }
      } catch {
        // Ignore an invalid saved view and use the defaults.
      }
    }
    viewStateLoadedRef.current = true;
  }, [mounted, projectId]);

  useEffect(() => {
    if (!mounted || !projectId || !viewStateLoadedRef.current) return;
    sessionStorage.setItem(`video-view-state-${projectId}`, JSON.stringify({
      frame: currentFrame,
      zoom: currentZoom,
      pan: stagePos,
      visibleFrames: halfWindow * 2,
    }));
  }, [mounted, projectId, currentFrame, currentZoom, stagePos, halfWindow]);

  const [stageWidth, setStageWidth] = useState(900);
  const [stageHeight, setStageHeight] = useState(700);
  const rootContainerRef = useRef<HTMLDivElement>(null);
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const [timelineHeight, setTimelineHeight] = useState(DEFAULT_TIMELINE_HEIGHT);
  const timelineResizeRef = useRef({
    isResizing: false,
    startY: 0,
    startHeight: DEFAULT_TIMELINE_HEIGHT,
  });

  const clampTimelineHeight = useCallback((height: number) => {
    const availableHeight = rootContainerRef.current?.clientHeight ?? 0;
    const maxHeight = Math.max(
      MIN_TIMELINE_HEIGHT,
      availableHeight - MIN_VIDEO_HEIGHT - 90,
    );

    return Math.min(Math.max(height, MIN_TIMELINE_HEIGHT), maxHeight);
  }, []);

  const handleTimelineResizeStart = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      timelineResizeRef.current = {
        isResizing: true,
        startY: event.clientY,
        startHeight: timelineHeight,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      document.body.style.cursor = "row-resize";
      document.body.style.userSelect = "none";
    },
    [timelineHeight],
  );

  const handleTimelineResizeMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const resize = timelineResizeRef.current;
      if (!resize.isResizing) return;

      setTimelineHeight(
        clampTimelineHeight(resize.startHeight + resize.startY - event.clientY),
      );
    },
    [clampTimelineHeight],
  );

  const handleTimelineResizeEnd = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!timelineResizeRef.current.isResizing) return;
      timelineResizeRef.current.isResizing = false;

      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Pointer capture may already have been released.
      }

      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    },
    [],
  );

  const resetTimelineHeight = useCallback(() => {
    setTimelineHeight(clampTimelineHeight(DEFAULT_TIMELINE_HEIGHT));
  }, [clampTimelineHeight]);

  useEffect(() => {
    const root = rootContainerRef.current;
    if (!root) return;

    const resizeObserver = new ResizeObserver(() => {
      setTimelineHeight((current) => clampTimelineHeight(current));
    });
    resizeObserver.observe(root);

    return () => {
      resizeObserver.disconnect();
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [clampTimelineHeight]);

  const [isToolbarOpen, setIsToolbarOpen] = useState(false);
  const toolbarOpenedByGuideRef = useRef(false);
  const [showTrajectoryLengths, setShowTrajectoryLengths] = useState(false);
  const [trajectoryLengthOrdering, setTrajectoryLengthOrdering] = useState<TrajectoryLengthOrdering>("length_desc");
  const [videoColorTheme, setVideoColorTheme] = useState<"light" | "dark">("light");
  const [isVideoColorThemePreferenceLoaded, setIsVideoColorThemePreferenceLoaded] = useState(false);

  useEffect(() => {
    const handleGuideStep = (event: Event) => {
      const { selector } = (event as CustomEvent<SystemGuideStepEventDetail>).detail;
      const isWorkspaceMenuStep = selector?.startsWith('[data-system-guide="menu-') ?? false;

      if (isWorkspaceMenuStep) {
        toolbarOpenedByGuideRef.current = true;
        setIsToolbarOpen(true);
      } else if (toolbarOpenedByGuideRef.current) {
        toolbarOpenedByGuideRef.current = false;
        setIsToolbarOpen(false);
      }
    };

    document.addEventListener(SYSTEM_GUIDE_STEP_EVENT, handleGuideStep);
    return () => document.removeEventListener(SYSTEM_GUIDE_STEP_EVENT, handleGuideStep);
  }, []);

  useEffect(() => {
    setVideoColorTheme(sessionStorage.getItem("videoColorTheme") === "dark" ? "dark" : "light");
    setIsVideoColorThemePreferenceLoaded(true);
  }, []);

  useEffect(() => {
    if (!isVideoColorThemePreferenceLoaded) return;
    sessionStorage.setItem("videoColorTheme", videoColorTheme);
  }, [videoColorTheme, isVideoColorThemePreferenceLoaded]);

  const [trajectoryFrames, setTrajectoryFrames] = useState(100);
  const [trajectoryFramesInput, setTrajectoryFramesInput] = useState("100");
  const [labelOffsetScale, setLabelOffsetScale] = useState(1);
  const [textSizeScale, setTextSizeScale] = useState(1);

  // ========== Shared frame mapping with measured padding ==========
  const [timelineWidth, setTimelineWidth] = useState(800);
  const [measuredPadding, setMeasuredPadding] = useState({ left: 60, right: 30 });

  // The timeline mounts after loading; observe the actual node when it appears.
  useLayoutEffect(() => {
    if (!timelineContainer) return;
    const measure = () => {
      const width = timelineContainer.clientWidth;
      if (width) setTimelineWidth(width);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(timelineContainer);
    return () => ro.disconnect();
  }, [timelineContainer]);

  const getObjectColor = useCallback((id: number) => {
    return getSharedObjectColor(id, videoColorTheme);
  }, [videoColorTheme]);

  const getTotalFrames = useCallback(() => {
    if (duration <= 0 || stableFpsRef.current <= 0) return 0;
    return Math.floor(duration * stableFpsRef.current);
  }, [duration]);

  const trajectoryLengthsQuery = useQuery({
    queryKey: ["trajectoryLengths", projectId, trajectoryLengthOrdering],
    queryFn: ({ signal }) => getTrajectoryLengths(projectId!, {
      ordering: trajectoryLengthOrdering,
      minLength: 1,
      maxLength: Math.max(1, getTotalFrames() + 1),
      signal,
    }),
    enabled: Boolean(projectId && showTrajectoryLengths && getTotalFrames() > 0),
    staleTime: 30_000,
  });

  const [objectPage, setObjectPage] = useState(0);
  const pageSize = 10;

  const scale = useMemo(() => {
    if (videoWidth && videoHeight) return Math.min(stageWidth / videoWidth, stageHeight / videoHeight);
    return 1;
  }, [videoWidth, videoHeight, stageWidth, stageHeight]);

  const displayWidth = useMemo(() => (videoWidth ? videoWidth * scale : stageWidth), [videoWidth, scale, stageWidth]);
  const displayHeight = useMemo(() => (videoHeight ? videoHeight * scale : stageHeight), [videoHeight, scale, stageHeight]);
  const offsetX = useMemo(() => (stageWidth - displayWidth) / 2, [stageWidth, displayWidth]);
  const offsetY = useMemo(() => (stageHeight - displayHeight) / 2, [stageHeight, displayHeight]);

  const mapX = useCallback((x: number) => offsetX + x * scale, [offsetX, scale]);
  const mapY = useCallback((y: number) => offsetY + y * scale, [offsetY, scale]);

  // Keep bulk IDs aligned with the live rectangle on the timeline.
  useLayoutEffect(() => {
    if (!isBulkSelectionActive) return;
    const bulk = useBulkLinkStore.getState();
    bulk.updateCaptureFrame(currentFrame);
    const updated = useBulkLinkStore.getState();
    if (updated.mode === 'link' && updated.rejected.length > 0) void updated.retryRejected();
  }, [isBulkSelectionActive, currentFrame, bulkSelection.captureStart, bulkSelection.generation]);

  // A saved rectangle is a live selection area. When playback reaches a
  // later frame, newly visible objects inside it join the active bulk list.
  useEffect(() => {
    if (bulkSelectionRectRef.current || !bulkSelectionRect || !isBulkSelectionActive || bulkSelection.busy || !projectId) return;
    // Both bulk modes automatically scan objects inside the rectangle.

    const left = Math.min(bulkSelectionRect.startX, bulkSelectionRect.endX);
    const right = Math.max(bulkSelectionRect.startX, bulkSelectionRect.endX);
    const top = Math.min(bulkSelectionRect.startY, bulkSelectionRect.endY);
    const bottom = Math.max(bulkSelectionRect.startY, bulkSelectionRect.endY);
    if (right - left < 4 || bottom - top < 4) return;

    // Do not call select() for an ID already known to the store: selecting an
    // existing ID intentionally changes its selection order, which would
    // trigger this effect again and cause a React update loop.
    const knownObjectIds = new Set([
      ...bulkSelection.objects.map(object => object.object_id),
      ...bulkSelection.candidates.map(object => object.object_id),
      ...bulkSelection.pending,
      ...bulkSelection.rejected.filter(id => {
        const reason = bulkSelection.rejectedReasons[id];
        // Bulk Delete may reject a trajectory only because the live interval
        // has not reached its full range yet. It must be rescanned as the
        // user advances frame-by-frame.
        const temporaryIntervalRejection = bulkSelection.mode === 'delete' &&
          (reason === 'Trajectory is outside the selected frame interval.' ||
            reason?.includes('is outside selected interval'));
        return !temporaryIntervalRejection && !reason?.startsWith('Trajectory extends beyond') && reason !== 'Trajectory data is incomplete or unavailable.';
      }),
      ...bulkSelection.excluded,
      ...bulkSelection.overlapping,
    ]);
    const intervalStart = Math.min(bulkSelection.captureStart ?? currentFrame, bulkSelection.captureEnd ?? currentFrame);
    const intervalEnd = Math.max(bulkSelection.captureStart ?? currentFrame, bulkSelection.captureEnd ?? currentFrame);
    if (bulkSelection.mode === 'delete') {
      const scanKey = `${bulkSelection.generation}:${currentFrame}:${intervalStart}:${intervalEnd}:${annotationMap.size}:${uniqueIdsData?.data?.objects?.length ?? 0}`;
      if (bulkDeleteScanKeyRef.current === scanKey) return;
      bulkDeleteScanKeyRef.current = scanKey;
      const rangesById = new Map((uniqueIdsData?.data?.objects ?? []).map(object => [Number(object.id), object]));
      Array.from(annotationMap.values())
        .filter(annotation => annotation.frame_id >= intervalStart && annotation.frame_id <= intervalEnd &&
          annotation.coordinates.length > 0 && !knownObjectIds.has(annotation.object_id))
        .filter(annotation => {
          // Reject partial overlap immediately. Bulk Delete candidates must
          // have every point of the visible annotation inside the rectangle.
          return coordinatesInsideRectangle(
            annotation.coordinates.map(([x, y]) => [mapX(x), mapY(y)]),
            { left, right, top, bottom },
          );
        })
        .forEach(annotation => {
          const range = rangesById.get(annotation.object_id);
          void bulkSelection.select(projectId, annotation.object_id, annotation.frame_id, "rectangle", range ? {
            object_id: annotation.object_id,
            start_frame: range.start_frame,
            end_frame: range.end_frame,
          } : undefined);
        });
      return;
    }
    const linkAnnotations = Array.from(annotationMap.values())
      .filter(annotation => {
        if (
          (bulkSelection.mode === 'link'
            ? annotation.frame_id < intervalStart || annotation.frame_id > intervalEnd
            : annotation.frame_id !== currentFrame) ||
          annotation.coordinates.length === 0 ||
          knownObjectIds.has(annotation.object_id)
        ) return false;
        const xs = annotation.coordinates.map(([x]) => mapX(x));
        const ys = annotation.coordinates.map(([, y]) => mapY(y));
        return bulkSelection.mode === 'link'
          ? coordinatesInsideRectangle(annotation.coordinates.map(([x, y]) => [mapX(x), mapY(y)]), { left, right, top, bottom })
          : Math.max(...xs) >= left && Math.min(...xs) <= right && Math.max(...ys) >= top && Math.min(...ys) <= bottom;
      });
    linkAnnotations.forEach(annotation => {
      void bulkSelection.select(projectId, annotation.object_id, annotation.frame_id, "rectangle");
    });
  }, [annotationMap, bulkSelection, bulkSelectionRect, currentFrame, isBulkSelectionActive, mapX, mapY, projectId, uniqueIdsData]);

  const isValidTrajectoryRange = useCallback(
    (start?: number | null, end?: number | null): start is number =>
      typeof start === "number" &&
      Number.isInteger(start) &&
      typeof end === "number" &&
      Number.isInteger(end) &&
      start <= end,
    []
  );

  // Numeric shortcuts apply only to objects whose transformed bounding box is
  // currently visible after zooming and panning the stage.
  const objectsInCurrentFrame = useMemo(() => {
    const rangesById = uniqueIdsData?.data?.objects
      ? new Map(uniqueIdsData.data.objects.map(object => [Number(object.id), object]))
      : null;
    const objects: { id: number; color: string }[] = [];
    for (const anno of annotationMap.values()) {
      if (anno.frame_id !== currentFrame || anno.coordinates.length === 0) continue;

      const knownRange = rangesById?.get(anno.object_id);
      if (knownRange && !isValidTrajectoryRange(knownRange.start_frame, knownRange.end_frame)) continue;

      const transformedXs = anno.coordinates.map(([x]) => stagePos.x + mapX(x) * stageScale.x);
      const transformedYs = anno.coordinates.map(([, y]) => stagePos.y + mapY(y) * stageScale.y);
      const minX = Math.min(...transformedXs);
      const maxX = Math.max(...transformedXs);
      const minY = Math.min(...transformedYs);
      const maxY = Math.max(...transformedYs);
      const isVisible = maxX >= 0 && minX <= stageWidth && maxY >= 0 && minY <= stageHeight;

      if (isVisible) objects.push({ id: anno.object_id, color: getObjectColor(anno.object_id) });
    }
    return objects.sort((a, b) => a.id - b.id);
  }, [annotationMap, currentFrame, getObjectColor, isValidTrajectoryRange, mapX, mapY, stageHeight, stagePos.x, stagePos.y, stageScale.x, stageScale.y, stageWidth, uniqueIdsData]);

  const visibleObjectIdsKey = useMemo(
    () => objectsInCurrentFrame.map(object => object.id).join(","),
    [objectsInCurrentFrame]
  );
  const totalPages = Math.ceil(objectsInCurrentFrame.length / pageSize);
  const currentPageObjects = objectsInCurrentFrame.slice(objectPage * pageSize, (objectPage + 1) * pageSize);

  useEffect(() => {
    setObjectPage(0);
  }, [currentFrame, visibleObjectIdsKey]);

  const getCircleRadius = () => Math.max(0.5, 1*(1/currentZoom));
  const getTrajectoryWidth = () => Math.max(0.5, 2*(1/currentZoom));
  // Keep text readable at the menu size while the stage zoom scales its offset.
  const getIdFontSize = () => (14 * textSizeScale) / currentZoom;
  const getBBoxStrokeWidth = () => Math.max(1, 4*(1/currentZoom));
  const getLabelOffset = () => 8 * labelOffsetScale;
  const getSkeletonWidth = () => Math.max(0.8, 0.8 * (1 / currentZoom));

  // Unique IDs helpers
  const isUniqueRangeLoaded = useCallback((start: number, end: number): boolean => {
    return loadedUniqueRangesRef.current.some(range => start >= range.start && end <= range.end);
  }, []);
  const isUniqueRangeLoading = useCallback((start: number, end: number): boolean => {
    const key = `${start}-${end}`;
    if (pendingUniqueRangesRef.current.has(key)) return true;
    for (const pendingKey of pendingUniqueRangesRef.current) {
      const [pStart, pEnd] = pendingKey.split("-").map(Number);
      if (!(end <= pStart || start >= pEnd)) return true;
    }
    return false;
  }, []);
  const addUniqueLoadedRange = useCallback((start: number, end: number) => {
    let newRanges = [...loadedUniqueRangesRef.current, { start, end }];
    newRanges.sort((a, b) => a.start - b.start);
    const merged: typeof newRanges = [];
    for (const range of newRanges) {
      if (merged.length === 0 || merged[merged.length-1].end < range.start - 1) {
        merged.push(range);
      } else {
        merged[merged.length-1].end = Math.max(merged[merged.length-1].end, range.end);
      }
    }
    loadedUniqueRangesRef.current = merged;
  }, []);
  
  const mergeUniqueCacheIntoState = useCallback(() => {
    const allObjects: any[] = [];
    for (const objects of uniqueDataCacheRef.current.values()) {
      allObjects.push(...objects);
    }
    const uniqueMap = new Map<number, any>();
    for (const obj of allObjects) {
      const normalized = {
        id: obj.id,
        start_frame: obj.start_frame,
        end_frame: obj.end_frame,
        start_coordinate: obj.start_coordinate,
        end_coordinate: obj.end_coordinate,
        N_frame: obj.N_frame,
        trk_len: obj.trk_len,
      };
      const existing = uniqueMap.get(normalized.id);
      const normalizedLength = normalized.end_frame - normalized.start_frame;
      const existingLength = existing ? existing.end_frame - existing.start_frame : -1;
      // A range request can return the same ID more than once while windows
      // are merged. Prefer the complete/longest absolute lifecycle; do not
      // let a later partial record replace the object's true start frame.
      if (
        !existing ||
        normalizedLength > existingLength ||
        (normalizedLength === existingLength && normalized.start_frame < existing.start_frame)
      ) {
        uniqueMap.set(normalized.id, normalized);
      }
    }
    setUniqueIdsData({
      status: "success",
      data: { project_id: projectId!, objects: Array.from(uniqueMap.values()) },
    });
  }, [projectId]);

  const pruneUniqueRanges = useCallback((currentFrameNum: number, keepWindow: number) => {
    const minKeep = currentFrameNum - keepWindow;
    const maxKeep = currentFrameNum + keepWindow;
    let changed = false;
    loadedUniqueRangesRef.current = loadedUniqueRangesRef.current.filter(range => {
      if (range.end < minKeep || range.start > maxKeep) {
        const key = `${range.start}-${range.end}`;
        if (uniqueDataCacheRef.current.has(key)) {
          uniqueDataCacheRef.current.delete(key);
          changed = true;
        }
        return false;
      }
      return true;
    });
    if (changed) mergeUniqueCacheIntoState();
  }, [mergeUniqueCacheIntoState]);

  const fetchUniqueRange = useCallback((startFrame: number, endFrame: number) => {
    if (!projectId) return;
    if (Date.now() < uniqueIdsNextRequestAtRef.current) return;
    const rangeKey = `${startFrame}-${endFrame}`;
    if (isUniqueRangeLoaded(startFrame, endFrame)) return;
    if (isUniqueRangeLoading(startFrame, endFrame)) return;
    if (uniqueIdsAbortRef.current) uniqueIdsAbortRef.current.abort();
    pendingUniqueRangesRef.current.clear();
    pendingUniqueRangesRef.current.add(rangeKey);
    const controller = new AbortController();
    uniqueIdsAbortRef.current = controller;
    // Avoid issuing a new range request on every playback frame. The range
    // loader will retry naturally on the next frame after this short window.
    uniqueIdsNextRequestAtRef.current = Date.now() + 300;
    setIsLoadingUnique(true);
    const chunks: Array<[number, number]> = [];
    for (let chunkStart = startFrame; chunkStart <= endFrame; chunkStart += 250) {
      chunks.push([chunkStart, Math.min(endFrame, chunkStart + 250)]);
    }
    Promise.all(chunks.map(([chunkStart, chunkEnd]) =>
      getUniqueIdsData(projectId, chunkStart, chunkEnd, controller.signal)
    ))
      .then(results => {
        if (controller.signal.aborted) return;
        const objects = results.flatMap(data => data?.data?.objects ?? []);
        if (objects.length > 0) {
          uniqueDataCacheRef.current.clear();
          loadedUniqueRangesRef.current = [];
          uniqueDataCacheRef.current.set(rangeKey, objects);
          addUniqueLoadedRange(startFrame, endFrame);
          mergeUniqueCacheIntoState();
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          if (String(err?.message).includes("HTTP 429")) {
            // Respect the server's rate limit before trying another window.
            uniqueIdsNextRequestAtRef.current = Date.now() + 3000;
            console.warn("[UniqueIDs] Rate limited; retrying shortly.");
          } else {
            console.error("[UniqueIDs] Fetch error:", err);
          }
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          pendingUniqueRangesRef.current.delete(rangeKey);
          setIsLoadingUnique(false);
        }
      });
  }, [projectId, isUniqueRangeLoaded, isUniqueRangeLoading, addUniqueLoadedRange, mergeUniqueCacheIntoState]);

  // ===== Refresh state =====
  const [refreshKey, setRefreshKey] = useState(0);

  // ===== Annotation helpers =====
  const isRangeAlreadyLoading = (start: number, end: number): boolean => {
    const key = `${start}-${end}`;
    if (loadedRangesKeyRef.current.has(key)) return true;
    if (pendingRangesRef.current.has(key)) return true;
    for (const pendingKey of pendingRangesRef.current) {
      const [pStart, pEnd] = pendingKey.split("-").map(Number);
      if (!(end <= pStart || start >= pEnd)) return true;
    }
    return false;
  };
  const isFrameLoaded = useCallback((frame: number): boolean => {
    return loadedRangesListRef.current.some(range => frame >= range.start && frame <= range.end);
  }, []);
  const addLoadedRange = useCallback((start: number, end: number) => {
    let newRanges = [...loadedRangesListRef.current, { start, end }];
    newRanges.sort((a, b) => a.start - b.start);
    const merged: typeof newRanges = [];
    for (const range of newRanges) {
      if (merged.length === 0 || merged[merged.length-1].end < range.start - 1) {
        merged.push(range);
      } else {
        merged[merged.length-1].end = Math.max(merged[merged.length-1].end, range.end);
      }
    }
    loadedRangesListRef.current = merged;
  }, []);
  const clearLoadedRanges = useCallback(() => {
    loadedRangesListRef.current = [];
    loadedRangesKeyRef.current.clear();
  }, []);

  const annotationGenerationRef = useRef(0);

  // ===== Annotation chunk fetch =====
  const chunkMutation = useMutation({
    gcTime: 0,
    mutationFn: async ({ start, end }: { start: number; end: number }) => {
      if (!projectId) return null;
      const key = `${start}-${end}`;
      if (abortRef.current) abortRef.current.abort();
      pendingRangesRef.current.clear();
      pendingRangesRef.current.add(key);
      const controller = new AbortController();
      abortRef.current = controller;
      const generation = annotationGenerationRef.current;
      try {
        const data = await getFrameRangeData(projectId, start, end, controller.signal);
        return { data, generation, signal: controller.signal };
      } finally {
        // An older cancelled request must not clear its replacement's entry.
        if (abortRef.current === controller) pendingRangesRef.current.delete(key);
      }
    },
    onSuccess: (result, { start, end }) => {
      if (!result || result.signal.aborted || result.generation !== annotationGenerationRef.current) return;
      const { data } = result;
      // Keep normalized annotations only, not the full response in mutation state.
      result.data = null;
      if (!data) return;
      const key = `${start}-${end}`;
      pendingRangesRef.current.delete(key);
      addLoadedRange(start, end);
      loadedRangesKeyRef.current.add(key);
      const loadedAnnotations: Annotation[] = [];
      const newTrajectoryFrames: TrajectoryFrame[] = [];
      data.objects?.forEach((obj: { frames: any[]; object_id: number }) => {
        obj.frames.forEach((f: any) => {
        loadedAnnotations.push({ object_id: obj.object_id, frame_id: f.frame_id, coordinates: f.coordinates, average: f.average,});
          if (f.average?.length === 2) newTrajectoryFrames.push({frame_id: f.frame_id, object_id: obj.object_id, coordinate: f.average,}); });
      });
      setAnnotationMap(prev => {
        const newMap = new Map(prev);
        loadedAnnotations.forEach(anno => {
          const key = `${anno.object_id}-${anno.frame_id}`;
          if (!newMap.has(key)) newMap.set(key, anno);
        });
        return newMap;
      });
      addTrajectoryPoints(newTrajectoryFrames);
      const startFrame = typeof data.start_frame === "number" ? data.start_frame : start;
      const endFrame = typeof data.end_frame === "number" ? data.end_frame : end;
      currentAnnoWindowRef.current = { start: startFrame, end: endFrame };
      if (!isFrameStepSequenceRef.current) setIsLoadingAnnotations(false);
      setAnnotationsReady(true);
    },
    onError: () => {
      if (!isFrameStepSequenceRef.current) setIsLoadingAnnotations(false);
    },
  });

  const abortRef = useRef<AbortController | null>(null);
  const currentAnnoWindowRef = useRef<{ start: number; end: number } | null>(null);
  const lastAnnoLoadTs = useRef<number>(0);

  // ===== Other effects =====
  useEffect(() => {
    return () => {
      if (frameStepTimerRef.current) clearTimeout(frameStepTimerRef.current);
      if (trajectoryUpdateIntervalRef.current) clearInterval(trajectoryUpdateIntervalRef.current);
    };
  }, []);
  useEffect(() => { setMounted(true); }, []);

  // Load session data
  useEffect(() => {
    if (!mounted) return;
    const storedProjectId = sessionStorage.getItem("projectId");
    const storedFps = sessionStorage.getItem("fps");
    const storedWidth = sessionStorage.getItem("width");
    const storedHeight = sessionStorage.getItem("height");
    const storedDuration = sessionStorage.getItem("duration");
    if (storedProjectId) setProjectId(Number(storedProjectId));
    if (storedFps && !originalFpsLoadedRef.current) {
      const originalFps = Number(storedFps);
      stableFpsRef.current = originalFps;
      setFps(originalFps);
      originalFpsLoadedRef.current = true;
    }
    if (storedWidth) setVideoWidth(Number(storedWidth));
    if (storedHeight) setVideoHeight(Number(storedHeight));
    if (storedDuration) setDuration(Number(storedDuration));
  }, [mounted]);

  useEffect(() => {
    if (!mounted || !originalFpsLoadedRef.current) return;
    if (fps !== stableFpsRef.current) setFps(stableFpsRef.current);
  }, [fps, mounted]);

  const trajectoryUpdateIntervalRef = useRef<NodeJS.Timeout | null>(null);
  useEffect(() => {
    if (!mounted) return;
    if (trajectoryUpdateIntervalRef.current) clearInterval(trajectoryUpdateIntervalRef.current);
    trajectoryUpdateIntervalRef.current = setInterval(() => {
      const currentTrajMap = trajectoriesRef.current;
      if (currentTrajMap.size > 0) setTrajectoryMap(new Map(currentTrajMap));
    }, 500);
    return () => { if (trajectoryUpdateIntervalRef.current) clearInterval(trajectoryUpdateIntervalRef.current); };
  }, [mounted]);
  
  const addTrajectoryPoints = useCallback((newTrajectoryFrames: TrajectoryFrame[]) => {
    const currentFrameNum = currentDisplayFrameRef.current;
    const cutoff = Math.max(0, currentFrameNum - trajectoryFrames);
    newTrajectoryFrames.forEach(traj => {
      if (traj.frame_id >= cutoff) {
        if (!trajectoriesRef.current.has(traj.object_id)) trajectoriesRef.current.set(traj.object_id, new Map());
        trajectoriesRef.current.get(traj.object_id)!.set(traj.frame_id, traj.coordinate);
      }
    });
  }, [trajectoryFrames]);

  const getTrajectoryPointsUpToCurrent = useCallback((objectId: number, upToFrame: number): number[] => {
    const frameTrajectory = trajectoryMap.get(objectId);
    if (!frameTrajectory || frameTrajectory.size < 2) return [];
    const windowStart = Math.max(0, upToFrame - trajectoryFrames);
    const sortedFrames = Array.from(frameTrajectory.keys()).sort((a,b)=>a-b).filter(
      fid => fid >= windowStart && fid <= upToFrame
    );
    if (sortedFrames.length < 2) return [];
    const points: number[] = [];
    sortedFrames.forEach(fid => { const [x,y] = frameTrajectory.get(fid)!; points.push(x,y); });
    return points;
  }, [trajectoryMap, trajectoryFrames]);

  const getAllObjectIds = useCallback(() => Array.from(trajectoryMap.keys()).sort((a,b)=>a-b), [trajectoryMap]);
  const setCursorStyle = useCallback((cursor: string) => { if (stageRef.current) stageRef.current.container().style.cursor = cursor; }, []);

  useEffect(() => {
    if (!stageRef.current) return;
    if (isBulkSelectionActive) {
      setCursorStyle("crosshair");
      return;
    }
    setCursorStyle("grab");
  }, [isBulkSelectionActive, setCursorStyle]);

  // ===== Undo / Redo & Activity Logs =====
  const activityLogsQuery = useQuery({ queryKey: ["activity-logs", projectId], queryFn: () => getActivityLogs(projectId!), enabled: !!projectId && mounted });
  const exportMutation = useMutation({
    mutationFn: () => exportTrk(projectId!),
    onMutate: () => { setIsExporting(true); setDownloadUrl(null); },
    onSuccess: (response) => { setDownloadUrl(response.data.download_url); setTrkVersion(response.data.trk_version); setIsExporting(false); safeToast({ title: "Export Completed", duration: 1500 }); },
    onError: () => { setIsExporting(false); setDownloadUrl(null); safeToast({ title: "Export Failed", variant: "destructive", duration: 1500 }); },
  });

  // ===== NEW: State and mutations for undo/redo loading dialog =====
  const [isUndoRedoLoading, setIsUndoRedoLoading] = useState(false);

  const undoMutation = useMutation({
    mutationFn: () => undoAction(projectId!),
    onMutate: () => setIsUndoRedoLoading(true),
    onSuccess: () => {
      safeToast({ title: "Undo successful", duration: 1500 });
      if (video) window.dispatchEvent(new CustomEvent("operationComplete", { detail: { frameId: currentDisplayFrameRef.current } }));
    },
    onError: () => safeToast({ title: "Undo failed", variant: "destructive", duration: 1500 }),
    onSettled: () => setIsUndoRedoLoading(false),
  });

  const redoMutation = useMutation({
    mutationFn: () => redoAction(projectId!),
    onMutate: () => setIsUndoRedoLoading(true),
    onSuccess: () => {
      safeToast({ title: "Redo successful", duration: 1500 });
      if (video) window.dispatchEvent(new CustomEvent("operationComplete", { detail: { frameId: currentDisplayFrameRef.current } }));
    },
    onError: () => safeToast({ title: "Redo failed", variant: "destructive", duration: 1500 }),
    onSettled: () => setIsUndoRedoLoading(false),
  });

  const [isConfusionRunning, setIsConfusionRunning] = useState(false);
  const recalculateMutation = useMutation({
    mutationFn: () => recalculateConfusion(Number(projectId)),
    onSuccess: () => {
      safeToast({ title: "Success", description: "Confusion recalculation started", duration: 3000, className: "text-green-600" });
      setIsConfusionRunning(true);
      const interval = setInterval(async () => {
        try {
          const response = await getConfusionStatus(Number(projectId));
          const status = response.confusion_status;
          console.log("Confusion Status:", status);
          if (status === "COMPLETED") {
            clearInterval(interval);
            setIsConfusionRunning(false);
            safeToast({ title: "Completed", description: "Confusion recalculation completed successfully", duration: 5000, className: "text-green-600" });
          } else if (status === "FAILED") {
            clearInterval(interval);
            setIsConfusionRunning(false);
            safeToast({ title: "Failed", description: "Confusion recalculation failed", variant: "destructive" });
          }
        } catch {
          clearInterval(interval);
          setIsConfusionRunning(false);
          safeToast({ title: "Error", description: "Failed to check confusion status", variant: "destructive" });
        }
      }, 8000);
    },
  });

  // ===== REFRESH FUNCTION =====
  const handleRefresh = useCallback(() => {
    // Invalidate React Query caches
    queryClient.invalidateQueries({ queryKey: ["activity-logs"] });

    // Clear annotations and trajectories
    setAnnotationMap(new Map());
    trajectoriesRef.current = new Map();
    setTrajectoryMap(new Map());
    clearLoadedRanges();
    loadedRangesKeyRef.current.clear();
    pendingRangesRef.current.clear();

    // Clear unique IDs cache
    uniqueIdsAbortRef.current?.abort();
    loadedUniqueRangesRef.current = [];
    pendingUniqueRangesRef.current.clear();
    uniqueDataCacheRef.current.clear();
    setUniqueIdsData(null);

    // Clear timeline points
    setTimelinePoints([]);

    // Trigger refetch of activity logs
    activityLogsQuery.refetch();

    // Increment refresh key to trigger effects that depend on it
    setRefreshKey(prev => prev + 1);

    // Force re-fetch annotations for current window
    const totalFrames = getTotalFrames();
    if (totalFrames > 0 && projectId) {
      const windowFrames = Math.round(6 * stableFpsRef.current);
      const windowStart = Math.max(0, currentFrame - windowFrames);
      const windowEnd = Math.min(currentFrame + windowFrames, totalFrames);
      if (!isRangeAlreadyLoading(windowStart, windowEnd)) {
        chunkMutation.mutate({ start: windowStart, end: windowEnd });
      }
    }

    safeToast({ title: "Data refreshed", duration: 1500 });
  }, [queryClient, projectId, currentFrame, getTotalFrames, chunkMutation, isRangeAlreadyLoading, safeToast, activityLogsQuery, clearLoadedRanges]);

  // Reset before fetching when the project or window changes.
  useEffect(() => {
    uniqueIdsAbortRef.current?.abort();
    loadedUniqueRangesRef.current = [];
    pendingUniqueRangesRef.current.clear();
    uniqueDataCacheRef.current.clear();
    setUniqueIdsData(null);
    return () => { uniqueIdsAbortRef.current?.abort(); };
  }, [projectId, halfWindow]);

  useEffect(() => {
    if (!projectId) return;
    const totalFrames = getTotalFrames();
    if (totalFrames === 0) return;
    // Load the complete visible window. fetchUniqueRange splits large ranges
    // into API-safe chunks, so this must not be capped to 100 frames.
    const uniqueHalfWindow = halfWindow;
    pruneUniqueRanges(currentFrame, Math.max(375, halfWindow + 25));
    const visibleStart = Math.max(0, currentFrame - uniqueHalfWindow);
    const visibleEnd = Math.min(totalFrames, currentFrame + uniqueHalfWindow);
    if (isUniqueRangeLoaded(visibleStart, visibleEnd)) return;
    const buffer = 25;
    fetchUniqueRange(Math.max(0, visibleStart - buffer), Math.min(totalFrames, visibleEnd + buffer));
  }, [projectId, currentFrame, getTotalFrames, halfWindow, pruneUniqueRanges, fetchUniqueRange, isUniqueRangeLoaded, refreshKey]);

  useEffect(() => {
    const handleOperationComplete = () => {
      timelineAbortRef.current?.abort();
      timelineRangeRef.current = null;
      uniqueIdsAbortRef.current?.abort();
      skeletonTimelineAbortRef.current?.abort();
      skeletonTimelineRangeRef.current = null;
      setSkeletonTimelinePoints([]);
      setIsSkeletonTimelineLoading(false);
      loadedUniqueRangesRef.current = [];
      pendingUniqueRangesRef.current.clear();
      uniqueDataCacheRef.current.clear();
      setUniqueIdsData(null);
      setTimelinePoints([]);
      setRefreshKey(prev => prev + 1);
    };
    window.addEventListener("operationComplete", handleOperationComplete);
    return () => window.removeEventListener("operationComplete", handleOperationComplete);
  }, []);

  const timelineObjects = useMemo(() => {
    if (!bulkSelection.active || bulkSelection.projectId !== Number(projectId)) return selectedObjects;
    // Show every confirmed bulk selection in its object color on the timeline.
    return bulkSelection.objects.map(({ object_id }) => ({ object_id }));
  }, [bulkSelection.active, bulkSelection.projectId, bulkSelection.objects, projectId, selectedObjects]);

  const selectedTimelineObjectIds = useMemo(
    () => timelineObjects.map(object => object.object_id).sort((a, b) => a - b).join(","),
    [timelineObjects]
  );

  // A loaded or pending buffered window covers many playback frames.
  // Only replace it when its visible range or data identity changes.
  useEffect(() => {
    const totalFrames = getTotalFrames();
    if (!projectId || !selectedTimelineObjectIds || totalFrames <= 0) {
      timelineAbortRef.current?.abort();
      timelineRangeRef.current = null;
      setTimelinePoints([]);
      return;
    }
    const key = `${projectId}|${selectedTimelineObjectIds}|${halfWindow}|${refreshKey}`;
    const visibleStart = Math.max(0, currentFrame - halfWindow);
    const visibleEnd = Math.min(totalFrames, currentFrame + halfWindow);
    const loaded = timelineRangeRef.current;
    if (loaded?.key === key && visibleStart >= loaded.start && visibleEnd <= loaded.end) return;

    timelineAbortRef.current?.abort();
    const controller = new AbortController();
    timelineAbortRef.current = controller;
    // Retain the previous chart while the next window loads during keyboard
    // navigation; replacing it with an empty array causes marker flicker.
    // Request roughly 1.5× the visible range: 100 visible frames requests
    // about 150 frames, while 1000 requests about 1500.
    const buffer = Math.max(1, Math.round(halfWindow * 0.25));
    const start = Math.max(0, visibleStart - buffer);
    const end = Math.min(totalFrames, visibleEnd + buffer);
    timelineRangeRef.current = { start, end, key };
    getTimelineData(projectId, start, end, selectedTimelineObjectIds, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        const points: Array<{ frame: number; x: number; y: number; objectId: number }> = [];
        Object.entries(data?.f ?? {}).forEach(([frameStr, objects]: any) => {
          Object.entries(objects).forEach(([objectIdStr, coords]: any) => {
            if (Array.isArray(coords) && coords.length >= 2) {
              points.push({ frame: Number(frameStr), x: coords[0], y: coords[1], objectId: Number(objectIdStr) });
            }
          });
        });
        setTimelinePoints(points);
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        timelineRangeRef.current = null;
        console.error("[Timeline] Fetch error:", error);
      });
  }, [projectId, selectedTimelineObjectIds, currentFrame, getTotalFrames, halfWindow, refreshKey]);

  useEffect(() => () => timelineAbortRef.current?.abort(), []);

  // ---- MODIFIED: chartData now includes every frame in the visible window with nulls ----
  const uniqueObjectIds = useMemo(() => Array.from(new Set(timelinePoints.map(p => p.objectId))), [timelinePoints]);

  // Use measured padding (falls back to hardcoded 60/30 if measurement hasn't run yet)
  const { frameToX, minFrame, maxFrame, plotWidth } = useFrameMapping(
    timelineWidth,
    currentFrame,
    halfWindow,
    measuredPadding.left,
    measuredPadding.right
  );

  const fullVideoRangeObjects = useMemo(() => {
    return (markerRanges?.data?.objects ?? []).map(object => ({
      id: object.id,
      start_frame: object.start_frame,
      end_frame: object.end_frame,
    })).filter(object =>
      Number.isInteger(object.id) &&
      Number.isFinite(object.start_frame) &&
      Number.isFinite(object.end_frame) &&
      object.start_frame >= 0 &&
      object.end_frame >= object.start_frame
    );
  }, [markerRanges]);
  const displayedClipStart = isBulkSelectionActive ? bulkSelection.captureStart : clipStartFrame;
  const clipDisplayEnd = (isBulkSelectionActive ? bulkSelection.captureEnd : clipEndFrame) ?? currentFrame;
  const clipRangeMin = displayedClipStart === null ? null : Math.min(displayedClipStart, clipDisplayEnd);
  const clipRangeMax = displayedClipStart === null ? null : Math.max(displayedClipStart, clipDisplayEnd);
  const visibleClipStart = clipRangeMin === null ? null : Math.max(clipRangeMin, minFrame);
  const visibleClipEnd = clipRangeMax === null ? null : Math.min(clipRangeMax, maxFrame);
  const hasVisibleClipRange = visibleClipStart !== null && visibleClipEnd !== null && visibleClipStart <= visibleClipEnd;
  const visibleGapStart = activeTrajectoryGap === null ? null : Math.max(activeTrajectoryGap.start_frame, minFrame);
  const visibleGapEnd = activeTrajectoryGap === null ? null : Math.min(activeTrajectoryGap.end_frame, maxFrame);
  const hasVisibleTrajectoryGap = visibleGapStart !== null && visibleGapEnd !== null && visibleGapStart <= visibleGapEnd;

  // Skeleton coordinates are loaded separately and only while Skeleton mode is active.
  // This keeps the existing mean-coordinate timeline and playback loading untouched.
  useEffect(() => {
    if (!isSkeletonCoordinateMode || !projectId || !selectedTimelineObjectIds) {
      skeletonTimelineAbortRef.current?.abort();
      skeletonTimelineAbortRef.current = null;
      skeletonTimelineRangeRef.current = null;
      setSkeletonTimelinePoints([]);
      if (isSkeletonTimelineLoading) setIsSkeletonTimelineLoading(false);
      return;
    }

    const totalFrames = getTotalFrames();
    if (totalFrames <= 0) return;
    const requestKey = `${projectId}|${selectedTimelineObjectIds}|${halfWindow}|${refreshKey}`;
    const visibleStart = Math.max(0, Math.floor(minFrame));
    const visibleEnd = Math.min(totalFrames, Math.ceil(maxFrame));
    const loaded = skeletonTimelineRangeRef.current;
    if (
      loaded &&
      loaded.objectIds === requestKey &&
      visibleStart >= loaded.start &&
      visibleEnd <= loaded.end
    ) return;

    const buffer = Math.max(1, Math.floor(halfWindow * 0.25));
    const requestStart = Math.max(0, visibleStart - buffer);
    const requestEnd = Math.min(totalFrames, visibleEnd + buffer);
    const controller = new AbortController();
    skeletonTimelineAbortRef.current?.abort();
    skeletonTimelineAbortRef.current = controller;
    skeletonTimelineRangeRef.current = {
      start: requestStart,
      end: requestEnd,
      objectIds: requestKey,
    };
    if (loaded?.objectIds !== requestKey) setSkeletonTimelinePoints([]);
    setIsSkeletonTimelineLoading(true);

    const selectedIdSet = new Set(selectedTimelineObjectIds.split(",").map(Number));
    getFrameRangeData(projectId, requestStart, requestEnd, controller.signal)
      .then(response => {
        if (!response || controller.signal.aborted) return;
        const payload = response.data ?? response;
        const objects = payload.objects ?? [];
        const points: Array<{ frame: number; objectId: number; coordinates: [number, number][] }> = [];

        objects.forEach((object: any) => {
          const objectId = Number(object.object_id);
          if (!selectedIdSet.has(objectId)) return;
          const frames = object.frames ?? (payload.frame_number !== undefined
            ? [{ frame_number: payload.frame_number, coordinates: object.coordinates }]
            : []);
          frames.forEach((frameData: any) => {
            const frame = Number(frameData.frame_id ?? frameData.frame_number);
            const coordinates = Array.isArray(frameData.coordinates)
              ? frameData.coordinates.filter((point: unknown): point is [number, number] =>
                  Array.isArray(point) && point.length >= 2 &&
                  Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])))
                  .map(([x, y]: [number, number]) => [Number(x), Number(y)] as [number, number])
              : [];
            if (Number.isFinite(frame) && coordinates.length > 0) {
              points.push({ frame, objectId, coordinates });
            }
          });
        });
        setSkeletonTimelinePoints(points);
      })
      .catch(error => {
        if (!controller.signal.aborted && error?.name !== "AbortError") {
          console.error("[Skeleton Timeline] Fetch error:", error);
          setSkeletonTimelinePoints([]);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsSkeletonTimelineLoading(false);
      });
  }, [getTotalFrames, halfWindow, isSkeletonCoordinateMode, isSkeletonTimelineLoading, maxFrame, minFrame, projectId, refreshKey, selectedTimelineObjectIds]);

  useEffect(() => () => skeletonTimelineAbortRef.current?.abort(), []);

  const chartData = useMemo(() => {
    if (timelinePoints.length === 0) return [];

    const frameMin = Math.floor(minFrame);
    const frameMax = Math.floor(maxFrame);
    // Build array of all frames from min to max
    const allFrames: number[] = [];
    for (let f = frameMin; f <= frameMax; f++) {
      allFrames.push(f);
    }

    // Initialize map with nulls for each object & coordinate
    const dataMap = new Map<number, any>();
    allFrames.forEach(f => {
      const row: any = { frame: f };
      uniqueObjectIds.forEach(id => {
        if (coordinateMode === "x" || coordinateMode === "xy") {
          row[`obj_${id}_x`] = null;
        }
        if (coordinateMode === "y" || coordinateMode === "xy") {
          row[`obj_${id}_y`] = null;
        }
      });
      dataMap.set(f, row);
    });

    // Overwrite with actual data where available
    timelinePoints.forEach(p => {
      const row = dataMap.get(p.frame);
      if (row) {
        if (coordinateMode === "x" || coordinateMode === "xy") {
          row[`obj_${p.objectId}_x`] = p.x;
        }
        if (coordinateMode === "y" || coordinateMode === "xy") {
          row[`obj_${p.objectId}_y`] = p.y;
        }
      }
    });

    return Array.from(dataMap.values()).sort((a, b) => a.frame - b.frame);
  }, [timelinePoints, coordinateMode, minFrame, maxFrame, uniqueObjectIds]);

  const skeletonSeries = useMemo(() => {
    const keys = new Map<string, { objectId: number; pointIndex: number }>();
    skeletonTimelinePoints.forEach(point => {
      point.coordinates.forEach((_, pointIndex) => {
        const key = `${point.objectId}-${pointIndex}`;
        if (!keys.has(key)) keys.set(key, { objectId: point.objectId, pointIndex });
      });
    });
    return Array.from(keys.values());
  }, [skeletonTimelinePoints]);

  const skeletonChartData = useMemo(() => {
    const rows = new Map<number, { frame: number; [key: string]: number | null }>();

    // Fast lookup map for frame-to-frame velocity: objectId -> (frame -> coordinates)
    const coordsLookup = new Map<number, Map<number, [number, number][]>>();
    skeletonTimelinePoints.forEach(p => {
      let objectMap = coordsLookup.get(p.objectId);
      if (!objectMap) {
        objectMap = new Map();
        coordsLookup.set(p.objectId, objectMap);
      }
      objectMap.set(p.frame, p.coordinates);
    });

    skeletonTimelinePoints.forEach(point => {
      if (point.frame < minFrame || point.frame > maxFrame) return;
      const row = rows.get(point.frame) ?? { frame: point.frame };
      const nextFrameCoords = coordsLookup.get(point.objectId)?.get(point.frame + 1);

      point.coordinates.forEach(([x, y], pointIndex) => {
        row[`obj_${point.objectId}_point_${pointIndex}_x`] = x;
        row[`obj_${point.objectId}_point_${pointIndex}_y`] = y;

        // Velocity (displacement in px) to the next frame
        if (nextFrameCoords && nextFrameCoords[pointIndex]) {
          const [nextX, nextY] = nextFrameCoords[pointIndex];
          const speed = Math.hypot(nextX - x, nextY - y);
          row[`obj_${point.objectId}_point_${pointIndex}_speed`] = Number(speed.toFixed(2));
        } else {
          row[`obj_${point.objectId}_point_${pointIndex}_speed`] = null;
        }
      });
      rows.set(point.frame, row);
    });

    return Array.from(rows.values()).sort((a, b) => a.frame - b.frame);
  }, [maxFrame, minFrame, skeletonTimelinePoints]);

  // ===== MEASURE actual axis offset and update measuredPadding =====
  useLayoutEffect(() => {
    if (!timelineContainerRef.current) return;
    const container = timelineContainerRef.current;

    const measure = () => {
      const axisLine = container.querySelector('.recharts-xAxis .recharts-cartesian-axis-line');
      if (!axisLine) return;
      const axisRect = (axisLine as SVGLineElement).getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const left = axisRect.left - containerRect.left;
      // Match the content width used by both charts, excluding the scrollbar.
      const right = container.clientWidth - (axisRect.right - containerRect.left);

      // Uncomment for debugging:
      // console.log('Measured padding:', { left, right, containerWidth: containerRect.width });

      setMeasuredPadding(prev =>
        (Math.abs(prev.left - left) > 0.5 || Math.abs(prev.right - right) > 0.5)
          ? { left, right }
          : prev
      );
    };

    // Measure immediately, then on any resize or DOM change that could affect layout.
    measure();

    const ro = new ResizeObserver(measure);
    ro.observe(container);

    const mo = new MutationObserver(measure);
    mo.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });

    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [timelineContainer, timelineWidth, currentFrame, halfWindow]); // re-measure when the frame range changes

  // Prune once per playback second, rather than copying the cache every frame.
  const annotationCleanupFrame = Math.floor(currentFrame / Math.max(1, Math.round(fps))) * Math.max(1, Math.round(fps));
  useEffect(() => {
    if (!mounted || annotationMap.size === 0) return;
    const keepBehind = Math.max(trajectoryFrames, Math.round(6 * stableFpsRef.current));
    const minFrame = Math.max(0, annotationCleanupFrame - keepBehind);
    const maxFrame = annotationCleanupFrame + Math.round(6 * stableFpsRef.current);
    let newMap: Map<string, Annotation> | null = null;
    for (const [key, anno] of annotationMap.entries()) {
      if (anno.frame_id < minFrame || anno.frame_id > maxFrame) {
        if (!newMap) newMap = new Map(annotationMap);
        newMap.delete(key);
      }
    }
    loadedRangesListRef.current = loadedRangesListRef.current
      .filter(range => range.end >= minFrame && range.start <= maxFrame)
      .map(range => ({ start: Math.max(range.start, minFrame), end: Math.min(range.end, maxFrame) }));
    loadedRangesKeyRef.current.clear();
    if (newMap) setAnnotationMap(newMap);
  }, [annotationCleanupFrame, annotationMap, mounted, trajectoryFrames]);

  // Keep only the configured trailing trajectory window cached.
  useEffect(() => {
    if (!mounted) return;
    const cutoffFrame = Math.max(0, currentFrame - trajectoryFrames);
    const lastKeptFrame = currentFrame + Math.round(6 * stableFpsRef.current);
    let prunedAny = false;
    for (const [objId, frameMap] of trajectoriesRef.current.entries()) {
      for (const frameId of frameMap.keys()) if (frameId < cutoffFrame || frameId > lastKeptFrame) { frameMap.delete(frameId); prunedAny = true; }
      if (frameMap.size === 0) trajectoriesRef.current.delete(objId);
    }
    if (prunedAny) {
      setTrajectoryMap(new Map(trajectoriesRef.current));
    }
  }, [currentFrame, mounted, trajectoryFrames]);

  // ===== Undo/Redo and operations =====
  useEffect(() => {
    if (!mounted) return;
    const handleLinkingComplete = (event: any) => {
      const frameId = currentDisplayFrameRef.current;
      if (!video) return;
      annotationGenerationRef.current += 1;
      abortRef.current?.abort();
      pendingRangesRef.current.clear();
      currentAnnoWindowRef.current = null;
      setAnnotationsReady(false);
      activityLogsQuery.refetch();
      setAnnotationMap(new Map());
      trajectoriesRef.current = new Map();
      setTrajectoryMap(new Map());
      clearLoadedRanges();
      setIsLoadingAnnotations(true);
      const windowFrames = Math.round(6 * stableFpsRef.current);
      const totalFrames = Math.floor(video.duration * stableFpsRef.current);
      const windowStart = Math.max(0, frameId);
      const windowEnd = Math.min(frameId + windowFrames, totalFrames);
      chunkMutation.mutate({ start: Math.max(0, windowStart - 600), end: windowEnd });
    };
    window.addEventListener("operationComplete", handleLinkingComplete);
    return () => window.removeEventListener("operationComplete", handleLinkingComplete);
  }, [video, activityLogsQuery, mounted]);

  const undoCount = activityLogsQuery.data?.data?.total_undo_can_perform ?? 0;
  const totalLength = activityLogsQuery.data?.data?.total_length ?? 0;
  const redoCount = totalLength - undoCount;
  const canUndo = undoCount > 0;
  const canRedo = redoCount > 0;

  // ===== Frame stepping =====
  const handleFrameStep = useCallback((step: number, baseFrame?: number) => {
    if (!video || !Number.isFinite(video.duration)) return;
    video.pause();
    setIsPlaying(false);
    if (frameStepTimerRef.current) clearTimeout(frameStepTimerRef.current);
    isFrameStepRef.current = true;
    isFrameStepSequenceRef.current = true;
    frameStepTimerRef.current = setTimeout(() => {
      isFrameStepRef.current = false;
      isFrameStepSequenceRef.current = false;
    }, 500);
    const currentFps = stableFpsRef.current;
    const currentFrameNum = baseFrame ?? pendingFrameRef.current ?? currentDisplayFrameRef.current;
    const lastFrame = Math.max(0, Math.ceil(video.duration * currentFps) - 1);
    const newFrame = Math.min(Math.max(currentFrameNum + step, 0), lastFrame);
    if (isSeekingRef.current) {
      setPendingFrameVisual(newFrame);
      pendingFrameRef.current = newFrame;
      return;
    }
    if (newFrame === currentFrameNum) {
      isFrameStepRef.current = false;
      isFrameStepSequenceRef.current = false;
      return;
    }
    // Seek inside the frame interval to avoid decoding the preceding frame
    // when a timestamp on the boundary is rounded by the browser.
    const newTime = Math.min((newFrame + 0.25) / currentFps, video.duration);
    isSeekingRef.current = true;
    pendingFrameRef.current = newFrame;
    currentDisplayFrameRef.current = newFrame;
    setCurrentFrame(newFrame);
    video.currentTime = newTime;
    setCurrentTime(newTime);
    setSelectedFrameIndex(newFrame);
    sessionStorage.setItem("frameId", newFrame.toString());
    setIsLoadingAnnotations(false);
    setAnnotationsReady(true);
  }, [video]);

  const handleSliderChange = (val: number[]) => {
    setDragTime(val[0]);
    if (video && !video.paused) { video.pause(); setIsPlaying(false); }
    if (sliderTimeoutRef.current) clearTimeout(sliderTimeoutRef.current);
    sliderTimeoutRef.current = setTimeout(() => {
      if (!isFrameStepSequenceRef.current) {
        setAnnotationsReady(false);
        setIsLoadingAnnotations(true);
      }
    }, 100);
  };

  const handleSkip = (seconds: number) => {
    if (!video) return;
    const newTime = Math.min(Math.max(video.currentTime + seconds, 0), video.duration);
    handleSeek(newTime);
  };

  const handleFrameJump = async (targetFrame: number) => {
    if (!video) return;
    const totalFrames = Math.floor(video.duration * stableFpsRef.current);
    const safeFrame = Math.min(Math.max(targetFrame, 0), totalFrames);
    const safeTime = safeFrame / stableFpsRef.current;
    video.pause();
    setIsPlaying(false);
    handleSeek(safeTime);
    setFrameInput("");
  };

  useEffect(() => {
    const handleBulkFrameJump = (event: Event) => {
      const frame = (event as CustomEvent<number>).detail;
      if (Number.isInteger(frame)) void handleFrameJump(frame);
    };
    window.addEventListener('bulk-frame-jump', handleBulkFrameJump);
    return () => window.removeEventListener('bulk-frame-jump', handleBulkFrameJump);
  }, [handleFrameJump]);

  const handleSeek = async (time: number) => {
    if (!video || !Number.isFinite(video.duration) || !Number.isFinite(time)) return;
    focusedAnimalFrameRef.current = null;
    const safeTime = Math.min(Math.max(time, 0), video.duration);
    const lastFrame = Math.max(0, Math.ceil(video.duration * stableFpsRef.current) - 1);
    const targetFrame = Math.min(Math.round(safeTime * stableFpsRef.current), lastFrame);
    if (isSeekingRef.current) {
      setPendingFrameVisual(targetFrame);
      setTimeout(() => setPendingFrameVisual(null), 500);
      pendingFrameRef.current = targetFrame;
      return;
    }
    if (currentDisplayFrameRef.current === targetFrame && Math.abs(video.currentTime - safeTime) < 0.001) return;
    isSeekingRef.current = true;
    pendingFrameRef.current = targetFrame;

    currentDisplayFrameRef.current = targetFrame;
    setCurrentFrame(targetFrame);
    setCurrentTime(safeTime);
    setSelectedFrameIndex(targetFrame);

    const isWithinLoadedRange = loadedRangesListRef.current.some(range => targetFrame >= range.start && range.end >= targetFrame);
    if (!isWithinLoadedRange) {
      setAnnotationMap(new Map());
      trajectoriesRef.current = new Map();
      setTrajectoryMap(new Map());
      clearLoadedRanges();
    }

    if (isFrameLoaded(targetFrame)) {
      video.pause();
      setIsPlaying(false);
      video.currentTime = safeTime;
      setDragTime(null);
      setIsLoadingAnnotations(false);
      setAnnotationsReady(true);
      return;
    }

    video.pause();
    setIsPlaying(false);
    video.currentTime = safeTime;
    setDragTime(null);
    clearLoadedRanges();
    setAnnotationsReady(false);
    if (!isFrameStepSequenceRef.current) setIsLoadingAnnotations(true);
    const windowFrames = Math.round(6 * stableFpsRef.current);
    const totalFrames = Math.floor(video.duration * stableFpsRef.current);
    const TRAJECTORY_BUFFER = Math.max(trajectoryFrames, Math.round(stableFpsRef.current * 6));
    const windowStart = Math.max(0, targetFrame - TRAJECTORY_BUFFER);
    const windowEnd = Math.min(targetFrame + windowFrames, totalFrames);
    if (!isRangeAlreadyLoading(windowStart, windowEnd)) {
      chunkMutation.mutate({ start: windowStart, end: windowEnd });
    } else {
      setIsLoadingAnnotations(false);
    }
  };

  // Convert using the rendered width so responsive SVG scaling cannot offset frames.
  const clientXToTimelineFrame = useCallback((clientX: number) => {
    if (!timelineContainerRef.current) return;
    const container = timelineContainerRef.current;
    const containerRect = container.getBoundingClientRect();
    const mouseX = clientX - containerRect.left;
    const renderedPlotWidth = Math.max(
      1,
      container.clientWidth - measuredPadding.left - measuredPadding.right
    );
    const clampedX = Math.min(
      Math.max(mouseX, measuredPadding.left),
      measuredPadding.left + renderedPlotWidth
    );
    const fraction = (clampedX - measuredPadding.left) / renderedPlotWidth;
    return Math.round(minFrame + fraction * (maxFrame - minFrame));
  }, [maxFrame, measuredPadding.left, measuredPadding.right, minFrame]);

  const seekFromChartMouse = useCallback((clientX: number) => {
    const frame = clientXToTimelineFrame(clientX);
    if (frame === undefined) return;
    const targetTime = frame / stableFpsRef.current;
    handleSeek(targetTime);
    return frame;
  }, [clientXToTimelineFrame, handleSeek]);

  // ===== FIXED: mouse-move effect using container-relative coords and correct hit-testing =====
  useEffect(() => {
    if (!timelineContainerRef.current) return;
    const container = timelineContainerRef.current;

    const onMouseDown = (e: MouseEvent) => {
      const svg = (e.target as Element)?.closest?.('svg');
      if (!svg || !container.contains(svg)) return;
      e.preventDefault();
      setIsChartDragging(true);
      setHoverFrame(null);
      setHoverPos(null);
    };

    const onMouseMove = (e: MouseEvent) => {
      const svg = (e.target as Element)?.closest?.('svg');
      if (!svg || !container.contains(svg)) {
        setHoverFrame(null);
        setHoverPos(null);
        return;
      }

      const containerRect = container.getBoundingClientRect();
      const mouseX = e.clientX - containerRect.left;
      const mouseY = e.clientY - containerRect.top;

      if (!isChartDragging) {
        const frame = clientXToTimelineFrame(e.clientX);
        setHoverFrame(frame ?? null);
        setHoverPos({ x: mouseX, y: mouseY });
      } else {
        seekFromChartMouse(e.clientX);
      }
    };

    const onMouseUp = () => setIsChartDragging(false);

    const onMouseLeave = () => {
      setHoverFrame(null);
      setHoverPos(null);
    };

    const onClick = (e: MouseEvent) => {
      const svg = (e.target as Element)?.closest?.('svg');
      if (!svg || !container.contains(svg)) return;
      const frame = seekFromChartMouse(e.clientX);
      if (frame !== undefined) {
        safeToast({ title: `Jumped to frame ${frame}`, duration: 1500 });
      }
    };

    container.addEventListener('mousedown', onMouseDown);
    container.addEventListener('mousemove', onMouseMove);
    container.addEventListener('mouseup', onMouseUp);
    container.addEventListener('mouseleave', onMouseLeave);
    container.addEventListener('click', onClick);

    return () => {
      container.removeEventListener('mousedown', onMouseDown);
      container.removeEventListener('mousemove', onMouseMove);
      container.removeEventListener('mouseup', onMouseUp);
      container.removeEventListener('mouseleave', onMouseLeave);
      container.removeEventListener('click', onClick);
    };
  }, [clientXToTimelineFrame, seekFromChartMouse, isChartDragging, safeToast]);

  useEffect(() => {
    const handleBulkClipShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== "c") return;
      const target = document.activeElement as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      if (sessionStorage.getItem('dialogOpen') === 'true' || document.querySelector('[role="dialog"]')) return;
      const bulk = useBulkLinkStore.getState();
      if (!bulk.active || bulk.projectId !== Number(projectId) || !video) return;
      event.preventDefault();
      if (bulk.busy) return;
      if (bulk.capturePhase === 'ready') {
        safeToast({ title: "Bulk range is already ended", duration: 1500 });
        return;
      }
      if (bulk.capturePhase !== 'capturing') {
        safeToast({ title: "Select the parent object to start the bulk range", duration: 1500 });
        return;
      }
      // Storage is only synchronized on pause/seek. Read the live video clock
      // so Ctrl+C freezes the range even while playback continues.
      const frame = pendingFrameRef.current ?? Math.round(video.currentTime * stableFpsRef.current);
      if (!Number.isInteger(frame) || frame < 0) return;
      bulk.captureBoundary(frame);
      safeToast({ title: `End: frame ${frame}`, duration: 1200 });
    };
    // Capture globally so Bulk Link does not require the video canvas to be
    // clicked first. This also runs before browser-level copy handling.
    document.addEventListener('keydown', handleBulkClipShortcut, true);
    return () => document.removeEventListener('keydown', handleBulkClipShortcut, true);
  }, [projectId, safeToast, video]);

  const togglePlayPause = useCallback(() => {
    if (!video) return;
    if (video.paused) {
      video.play().then(() => setIsPlaying(true)).catch(() => safeToast({ title: "Click the play button", duration: 1500 }));
    } else {
      video.pause();
      setIsPlaying(false);
    }
  }, [video, safeToast]);

  // ===== Stage interactions =====
  const handleResetZoom = useCallback(() => {
    setStageScale({x:1,y:1});
    setStagePos({x:0,y:0});
    setCurrentZoom(1);
    setCursorStyle("grab");
    showZoomIndicator();
  }, [showZoomIndicator]);

  const handleWheel = useCallback((e: any) => {
    e.evt.preventDefault();
    if (!stageRef.current) return;
    const stage = stageRef.current;
    const oldScale = stage.scaleX();
    const pointer = stage.getPointerPosition();
    const mousePointTo = { x: (pointer.x - stage.x()) / oldScale, y: (pointer.y - stage.y()) / oldScale };
    let direction = e.evt.deltaY > 0 ? -1 : 1;
    if (e.evt.ctrlKey) direction = -direction;
    if (direction < 0 && oldScale <= 1.3) {      //At or below 130% zoom, Zoom Out resets directly to the normal 1× view. Above 130% zoom, Zoom Out decreases normally.
      handleResetZoom();
      return;
    }
    const newScale = direction > 0 ? oldScale * 1.1 : oldScale / 1.1;
    const clampedScale = Math.min(Math.max(newScale, 1), 10);
    setCurrentZoom(clampedScale);
    const newPos = { x: pointer.x - mousePointTo.x * clampedScale, y: pointer.y - mousePointTo.y * clampedScale };
    setStageScale({ x: clampedScale, y: clampedScale });
    setStagePos(newPos);
    showZoomIndicator();
  }, [handleResetZoom, showZoomIndicator]);

  const handleMouseDown = (e: any) => {
    // In Bulk Link or Bulk Delete mode, a left-button drag selects every visible object
    // whose annotation intersects the rectangle.  This deliberately runs
    // before normal panning, including when the drag starts on an annotation.
    const bulkRectangleLocked = isBulkSelectionActive && (savedBulkRectangleRef.current || bulkSelection.rectangle);
    if (isBulkSelectionActive && !bulkRectangleLocked && !bulkSelection.busy && e.evt.button === 0 && stageRef.current) {
      const pointer = stageRef.current.getPointerPosition();
      if (!pointer) return;
      const point = {
        x: (pointer.x - stagePos.x) / stageScale.x,
        y: (pointer.y - stagePos.y) / stageScale.y,
      };
      const rect = { startX: point.x, startY: point.y, endX: point.x, endY: point.y };
      bulkSelectionRectRef.current = rect;
      setBulkSelectionRect(rect);
      e.cancelBubble = true;
      setCursorStyle("crosshair");
      return;
    }

    if (e.evt.button === 0 || e.evt.button === 2) {
      if (e.target === e.target.getStage()) {
        setIsPanMode(true);
        setIsDragging(true);
        lastMousePosRef.current = { x: e.evt.clientX, y: e.evt.clientY };
        setCursorStyle("grabbing");
      }
    }
  };
  
  const handleMouseMove = (e: any) => {
    if (!stageRef.current) return;
    const bulkRectangleLocked = isBulkSelectionActive && (savedBulkRectangleRef.current || bulkSelection.rectangle);
    if (isBulkSelectionActive && !bulkRectangleLocked) {
      setCursorStyle("crosshair");
      if (bulkSelectionRectRef.current) {
        const pointer = stageRef.current.getPointerPosition();
        if (!pointer) return;
        const rect = {
          ...bulkSelectionRectRef.current,
          endX: (pointer.x - stagePos.x) / stageScale.x,
          endY: (pointer.y - stagePos.y) / stageScale.y,
        };
        bulkSelectionRectRef.current = rect;
        setBulkSelectionRect(rect);
        return;
      }
      return;
    }
    if (bulkSelectionRectRef.current) {
      const pointer = stageRef.current.getPointerPosition();
      if (!pointer) return;
      const rect = {
        ...bulkSelectionRectRef.current,
        endX: (pointer.x - stagePos.x) / stageScale.x,
        endY: (pointer.y - stagePos.y) / stageScale.y,
      };
      bulkSelectionRectRef.current = rect;
      setBulkSelectionRect(rect);
      return;
    }
    if (isDragging && isPanMode) {
      setCursorStyle("grabbing");
      const deltaX = e.evt.clientX - lastMousePosRef.current.x;
      const deltaY = e.evt.clientY - lastMousePosRef.current.y;
      setStagePos(prev => ({ x: prev.x + deltaX, y: prev.y + deltaY }));
      lastMousePosRef.current = { x: e.evt.clientX, y: e.evt.clientY };
    } else {
      setCursorStyle(e.target === e.target.getStage() ? "grab" : "default");
    }
  };
  
  const finishBulkRectangleSelection = useCallback(() => {
    const rect = bulkSelectionRectRef.current;
    bulkSelectionRectRef.current = null;
    if (!rect || !isBulkSelectionActive || bulkSelection.busy || !projectId) return;

    const left = Math.min(rect.startX, rect.endX);
    const right = Math.max(rect.startX, rect.endX);
    const top = Math.min(rect.startY, rect.endY);
    const bottom = Math.max(rect.startY, rect.endY);
    // A click chooses the parent without replacing the saved rectangle.
    if (right - left < 4 || bottom - top < 4) {
      setBulkSelectionRect(savedBulkRectangleRef.current);
      return;
    }

    savedBulkRectangleRef.current = rect;
    // Drawing starts capture automatically; Ctrl+C sets only the end.
    bulkSelection.armCapture({
      left: (left - offsetX) / scale, right: (right - offsetX) / scale,
      top: (top - offsetY) / scale, bottom: (bottom - offsetY) / scale,
    });
    const captureFrame = bulkSelection.mode === 'delete'
      ? (currentDisplayFrameRef.current ?? (video ? Math.round(video.currentTime * stableFpsRef.current) : currentFrame))
      : (pendingFrameRef.current ?? (video ? Math.round(video.currentTime * stableFpsRef.current) : currentFrame));
    bulkSelection.beginCapture(captureFrame);
    video?.pause();
    setIsPlaying(false);

    // Bulk Link uses the rectangle only as a search area. The parent must be
    // selected by clicking one object; Bulk Delete also waits for the live
    // interval checks before adding any object.
    safeToast({
      title: "Range started · Ctrl+C to end",
      duration: 1800,
    });
  }, [annotationMap, bulkSelection, currentFrame, isBulkSelectionActive, mapX, mapY, projectId, safeToast, video, offsetX, offsetY, scale]);

  const handleMouseUp = () => {
    if (bulkSelectionRectRef.current) finishBulkRectangleSelection();
    setIsDragging(false); setIsPanMode(false);
    // The rectangle gesture is complete. Keep Bulk Link active, but restore
    // normal canvas cursor/event behavior until the next drag starts.
    setCursorStyle("grab");
  };
  const handleMouseLeave = () => {
    if (bulkSelectionRectRef.current) finishBulkRectangleSelection();
    setIsDragging(false); setIsPanMode(false);
    setCursorStyle("default");
  };
  const handleContextMenu = (e: any) => e.evt.preventDefault();
  const handleTouchMove = useCallback((e: any) => {}, []);
  const handleTouchEnd = () => {};
  const handleTouchCancel = () => {
    bulkSelectionRectRef.current = null;
    setBulkSelectionRect(savedBulkRectangleRef.current);
    setIsDragging(false);
    setIsPanMode(false);
    setCursorStyle(isBulkSelectionActive ? "crosshair" : "default");
  };
  const handleZoomIn = () => {
    const ns = Math.min(stageScale.x * 1.1, 10);
    setStageScale({x:ns,y:ns});
    setCurrentZoom(ns);
    showZoomIndicator();
  };
  const handleZoomOut = useCallback(() => {
    if (stageScale.x <= 1.3) {
      handleResetZoom();
      return;
    }
    const ns = Math.max(stageScale.x / 1.1, 1);
    setStageScale({x:ns,y:ns});
    setCurrentZoom(ns);
    showZoomIndicator();
  }, [stageScale.x, handleResetZoom, showZoomIndicator]);
  // Auto‑pan
  const panToSelectedObject = useCallback(() => {
    if (focusedAnimalFrameRef.current === currentFrame) return;
    if (!autoPanEnabled || selectedObjects.length === 0 || isDragging || isPanMode) return;
    if (!stageRef.current || !video || stageWidth <= 0 || stageHeight <= 0) return;
    const selectedIds = new Set(selectedObjects.map(object => object.object_id));
    const visibleAnnotations = Array.from(annotationMap.values()).filter(
      anno => selectedIds.has(anno.object_id) && anno.frame_id === currentFrame && anno.coordinates.length > 0
    );
    if (visibleAnnotations.length === 0) return;

    if (selectedObjects.length === 2 && visibleAnnotations.length === 2) {
      // Fit both complete object boxes, rather than following either ID alone.
      const bounds = visibleAnnotations.map(annotation => {
        const xs = annotation.coordinates.map(([x]) => offsetX + x * scale);
        const ys = annotation.coordinates.map(([, y]) => offsetY + y * scale);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
        const halfWidth = (maxX - minX) * Math.max(1, bboxScale) / 2 + 5;
        const halfHeight = (maxY - minY) * Math.max(1, bboxScale) / 2 + 5;
        return { left: centerX - halfWidth, right: centerX + halfWidth,
          top: centerY - halfHeight, bottom: centerY + halfHeight };
      });
      const left = Math.min(...bounds.map(box => box.left));
      const right = Math.max(...bounds.map(box => box.right));
      const top = Math.min(...bounds.map(box => box.top));
      const bottom = Math.max(...bounds.map(box => box.bottom));
      const marginX = Math.min(80, stageWidth * 0.15);
      const marginY = Math.min(80, stageHeight * 0.15);
      const fitZoom = Math.max(1, Math.min(10,
        (stageWidth - 2 * marginX) / (right - left),
        (stageHeight - 2 * marginY) / (bottom - top)));
      const targetPos = {
        x: stageWidth / 2 - (left + right) / 2 * fitZoom,
        y: stageHeight / 2 - (top + bottom) / 2 * fitZoom,
      };
      setStageScale(previous => previous.x === fitZoom && previous.y === fitZoom
        ? previous : { x: fitZoom, y: fitZoom });
      setCurrentZoom(fitZoom);
      setStagePos(previous => previous.x === targetPos.x && previous.y === targetPos.y
        ? previous : targetPos);
      return;
    }

    // If only one selected object exists in this frame, follow it without
    // zooming in on the missing object's last known position.
    if (currentZoom <= 1.1) return;
    const currentAnnotation = visibleAnnotations[0];
    const objX = currentAnnotation.coordinates[0][0];
    const objY = currentAnnotation.coordinates[0][1];
    const stageObjX = offsetX + objX * scale;
    const stageObjY = offsetY + objY * scale;
    const stage = stageRef.current;
    const currentStageX = stage.x();
    const currentStageY = stage.y();
    const currentScale = stage.scaleX();

    const margin = 80;
    const marginInStage = margin / currentScale;
    const viewportLeft = -currentStageX / currentScale;
    const viewportRight = (stageWidth - currentStageX) / currentScale;
    const viewportTop = -currentStageY / currentScale;
    const viewportBottom = (stageHeight - currentStageY) / currentScale;

    let needsPan = false;
    let targetStageX = currentStageX;
    let targetStageY = currentStageY;

    if (stageObjX < viewportLeft + marginInStage || stageObjX > viewportRight - marginInStage) {
      needsPan = true;
      targetStageX = -stageObjX * currentScale + stageWidth / 2;
    }
    if (stageObjY < viewportTop + marginInStage || stageObjY > viewportBottom - marginInStage) {
      needsPan = true;
      targetStageY = -stageObjY * currentScale + stageHeight / 2;
    }

    if (needsPan) {
      const tolerance = 20;
      if (Math.abs(targetStageX - currentStageX) < tolerance && Math.abs(targetStageY - currentStageY) < tolerance) return;
      setStagePos({ x: targetStageX, y: targetStageY });
    }
  }, [selectedObjects, currentFrame, annotationMap, autoPanEnabled, isDragging, isPanMode, video, offsetX, offsetY, scale, stageWidth, stageHeight, currentZoom, bboxScale]);

  const handleBreakNavigationJump = useCallback((targetFrame: number) => {
    handleFrameJump(targetFrame);
  }, [handleFrameJump]);

  const objectMutation = useMutation({ 
    mutationFn: ({ projectId, objectId, frameId }: any) => getObjectData(projectId, objectId, frameId) 
  });

  const selectObjectForSlot = useCallback((objectId: number, slotIndex: 0 | 1) => {
    if (!projectId) return;
    const bulk = useBulkLinkStore.getState();
    if (bulk.active && bulk.projectId === Number(projectId)) {
      void bulk.select(Number(projectId), objectId, currentFrame);
      return;
    }
    if (slotIndex === 1 && selectedObjects.length === 0) {
      safeToast({ title: "Select a first object before selecting a second", duration: 1500 });
      return;
    }
    const alreadySelectedInOtherSlot = selectedObjects.some(
      (obj, idx) => idx !== slotIndex && obj.object_id === objectId
    );
    if (alreadySelectedInOtherSlot) {
      safeToast({ title: `Object ${objectId} is already selected in the other slot`, duration: 1500 });
      return;
    }
    objectMutation.mutate(
      { projectId: Number(projectId), objectId, frameId: currentFrame },
      {
        onSuccess: (meta) => {
          const startFrame = meta?.data?.start_frame;
          const endFrame = meta?.data?.end_frame;
          if (!isValidTrajectoryRange(startFrame, endFrame)) {
            safeToast({
              title: `Object ${objectId} has no valid trajectory data`,
              variant: "destructive",
              duration: 2000,
            });
            return;
          }
          setSelectedObjects(prev => {
            const newSelection = [...prev];
            newSelection[slotIndex] = {
              object_id: objectId,
              frame_id: currentFrame,
              start_frame: startFrame,
              end_frame: endFrame,
              is_inside: meta.data.is_inside,
            };
            return newSelection.slice(0, 2);
          });
          safeToast({ title: `Object ${objectId} set as ${slotIndex === 0 ? 'primary' : 'secondary'} selection`, duration: 1500 });
        },
        onError: () => safeToast({ title: `Failed to select object ${objectId}`, variant: "destructive", duration: 1500 })
      }
    );
  }, [selectedObjects, projectId, currentFrame, objectMutation, setSelectedObjects, autoPanEnabled, currentZoom, panToSelectedObject, safeToast, isValidTrajectoryRange]);

  useEffect(() => {
    if (mounted && annotationsReady) panToSelectedObject();
  }, [mounted, annotationsReady, panToSelectedObject]);

  useLayoutEffect(() => {
    const pending = pendingConfusionPanRef.current;
    if (!pending || pending.frame !== currentFrame || !annotationsReady || stageWidth <= 0 || stageHeight <= 0) return;
    const annotation = annotationMap.get(`${pending.objectId}-${pending.frame}`);
    if (!annotation?.coordinates.length || stageScale.x <= 0) return;
    const xs = annotation.coordinates.map(([x]) => offsetX + x * scale);
    const ys = annotation.coordinates.map(([, y]) => offsetY + y * scale);
    const centerX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const centerY = (Math.min(...ys) + Math.max(...ys)) / 2;
    setStagePos({
      x: stageWidth / 2 - centerX * stageScale.x,
      y: stageHeight / 2 - centerY * stageScale.y,
    });
    pendingConfusionPanRef.current = null;
  }, [annotationMap, annotationsReady, currentFrame, offsetX, offsetY, scale, stageHeight, stageScale.x, stageWidth]);

  // ===== Responsive stage sizing =====
  const updateStageSize = useCallback(() => {
    if (!videoContainerRef.current) return;
    const container = videoContainerRef.current;
    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;
    if (containerWidth <= 0 || containerHeight <= 0) return;

    let newWidth = containerWidth;
    let newHeight = containerHeight;

    if (videoWidth && videoHeight) {
      const aspectRatio = videoWidth / videoHeight;
      let w = containerWidth;
      let h = w / aspectRatio;
      if (h > containerHeight) {
        h = containerHeight;
        w = h * aspectRatio;
      }
      newWidth = w;
      newHeight = h;
    } else {
      newWidth = containerWidth;
      newHeight = containerHeight;
    }

    setStageWidth(newWidth);
    setStageHeight(newHeight);
  }, [videoWidth, videoHeight]);

  useLayoutEffect(() => {
    updateStageSize();
  }, [updateStageSize]);

  useEffect(() => {
    if (!videoContainerRef.current) return;
    const container = videoContainerRef.current;
    const resizeObserver = new ResizeObserver(updateStageSize);
    resizeObserver.observe(container);
    window.addEventListener('resize', updateStageSize);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', updateStageSize);
    };
  }, [updateStageSize]);

  // Video loading
  const API_BASE = process.env.NEXT_PUBLIC_SERVER_ENDPOINT;
  useEffect(() => {
    if (!mounted || !originalFpsLoadedRef.current) return;
    let disposeVideo: (() => void) | undefined;
    const loadVideo = async () => {
      const pid = sessionStorage.getItem("projectId");
      if (!pid) return;
      try {
        const vid = document.createElement("video");
        vid.crossOrigin = "anonymous";
        vid.src = `${API_BASE}/api/v1/videos/${pid}/project-stream/`;
        vid.loop = true;
        vid.muted = true;
        vid.playsInline = true;
        const lockedFps = stableFpsRef.current;
        const handleSeeked = () => {
          const targetFrame = pendingFrameRef.current;
          if (targetFrame !== null && Math.round(vid.currentTime * lockedFps) !== targetFrame) {
            // A newer request arrived during the previous seek. Actually seek
            // to it before publishing its frame number and annotations.
            vid.currentTime = Math.min((targetFrame + 0.25) / lockedFps, vid.duration);
            return;
          }
          if (targetFrame !== null) {
            const frame = targetFrame;
            isSeekingRef.current = false;
            pendingFrameRef.current = null;
            setPendingFrameVisual(null);
            sessionStorage.setItem("frameId", frame.toString());
            currentDisplayFrameRef.current = frame;
            setCurrentFrame(frame);
            setCurrentTime(vid.currentTime);
            setSelectedFrameIndex(frame);
            if (layerRef.current) layerRef.current.batchDraw();
            if (!isFrameLoaded(frame)) {
              const windowFrames = Math.round(6 * lockedFps);
              const totalFrames = Math.floor(vid.duration * lockedFps);
              const windowStart = Math.max(0, frame - 50);
              const windowEnd = Math.min(frame + windowFrames, totalFrames);
              if (!isFrameStepSequenceRef.current) setIsLoadingAnnotations(true);
              chunkMutation.mutate({ start: windowStart, end: windowEnd });
            } else {
              setAnnotationsReady(true);
              setIsLoadingAnnotations(false);
            }
            return;
          }
          const actualFrame = Math.round(vid.currentTime * lockedFps);
          isSeekingRef.current = false;
          currentDisplayFrameRef.current = actualFrame;
          setCurrentFrame(actualFrame);
          setCurrentTime(vid.currentTime);
          setSelectedFrameIndex(actualFrame);
          if (layerRef.current) layerRef.current.batchDraw();
          if (!isFrameLoaded(actualFrame)) {
            const windowFrames = Math.round(6 * lockedFps);
            const totalFrames = Math.floor(vid.duration * lockedFps);
            const windowStart = Math.max(0, actualFrame - 50);
            const windowEnd = Math.min(actualFrame + windowFrames, totalFrames);
            if (!isFrameStepSequenceRef.current) setIsLoadingAnnotations(true);
            chunkMutation.mutate({ start: windowStart, end: windowEnd });
          } else {
            setAnnotationsReady(true);
            setIsLoadingAnnotations(false);
          }
        };
        vid.addEventListener('seeked', handleSeeked);
        disposeVideo = () => {
          vid.pause();
          vid.removeEventListener('seeked', handleSeeked);
          vid.onloadedmetadata = null;
          vid.onerror = null;
          vid.removeAttribute('src');
          vid.load();
        };
        vid.onloadedmetadata = async () => {
          setIsLoadingAnnotations(true);
          setInitialLoadComplete(false);
          const storedFrame = sessionStorage.getItem("frameId");
          const initialFrame = storedFrame ? parseInt(storedFrame, 10) : 0;
          const safeInitialFrame = Number.isFinite(initialFrame)
            ? Math.max(0, Math.min(initialFrame, Math.max(0, Math.floor(vid.duration * lockedFps) - 1)))
            : 0;
          pendingFrameRef.current = safeInitialFrame;
          isSeekingRef.current = true;
          vid.currentTime = Math.min(safeInitialFrame / lockedFps, vid.duration);
          setCurrentFrame(safeInitialFrame);
          currentDisplayFrameRef.current = safeInitialFrame;
          setCurrentTime(vid.currentTime);
        };
        vid.onerror = () => safeToast({ title: "Error loading video", variant: "destructive", duration: 1500 });
        setVideo(vid);
      } catch (error) {
        safeToast({ title: "Failed to load video", variant: "destructive", duration: 1500 });
      }
    };
    loadVideo();
    return () => {
      disposeVideo?.();
      annotationGenerationRef.current += 1;
      abortRef.current?.abort();
      uniqueIdsAbortRef.current?.abort();
      skeletonTimelineAbortRef.current?.abort();
      pendingRangesRef.current.clear();
    };
  }, [mounted, originalFpsLoadedRef.current]);

  // ===== NEW: undo/redo mutations moved up, but we keep the keyboard shortcuts here =====
  useEffect(() => {
    if (!mounted) return;
    const handler = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const isDialogOpen = sessionStorage.getItem("dialogOpen") === "true";
      if (isDialogOpen) {return;}
      if (e.ctrlKey && e.key === "z" && canUndo) { e.preventDefault(); undoMutation.mutate(); }
      if (e.ctrlKey && (e.key === "y" || (e.shiftKey && e.key === "Z")) && canRedo) { e.preventDefault(); redoMutation.mutate(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [canUndo, canRedo, mounted, undoMutation, redoMutation]);

  // ===== NEW: Keyboard shortcut for refresh (Ctrl+R) =====
  useEffect(() => {
    if (!mounted) return;
    const handler = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const isDialogOpen = sessionStorage.getItem("dialogOpen") === "true";
      if (isDialogOpen) return;
      // Check for Ctrl+R (or Cmd+R on Mac)
      if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
        e.preventDefault();
        handleRefresh();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [mounted, handleRefresh]);

  const formatTime = (time: number) => `${Math.floor(time/60)}:${Math.floor(time%60).toString().padStart(2,"0")}`;
  
  useEffect(() => { if(video && mounted) video.playbackRate = playbackRate; }, [video, playbackRate, mounted]);
  useEffect(() => { if(!video || !layerRef.current || !mounted) return; let id: number; const update = () => { layerRef.current?.batchDraw(); id = requestAnimationFrame(update); }; update(); return () => cancelAnimationFrame(id); }, [video, mounted]);

  // timeupdate handler
  useEffect(() => {
    if (!video || !mounted) return;
    const vid = video;
    const handleTimeUpdate = () => {
      const newFrame = Math.round(vid.currentTime * stableFpsRef.current);
      if (!isSeekingRef.current || pendingFrameRef.current === null) {
        currentDisplayFrameRef.current = newFrame;
        setCurrentFrame(newFrame);
        setCurrentTime(vid.currentTime);
      }
      const now = performance.now();
      if (!vid.paused && !isSeekingRef.current && now - lastAnnoLoadTs.current > 500 && pendingRangesRef.current.size === 0) {
        const lastFrame = Math.max(0, Math.ceil(vid.duration * stableFpsRef.current) - 1);
        if (!Number.isFinite(lastFrame)) return;
        const frame = Math.min(newFrame, lastFrame);
        const loadedRange = loadedRangesListRef.current.find(range => frame >= range.start && frame <= range.end);
        const windowSize = Math.max(1, Math.round(6 * stableFpsRef.current));
        const prefetchFrames = Math.max(1, Math.round(2 * stableFpsRef.current * vid.playbackRate));
        if (!loadedRange || loadedRange.end - frame <= prefetchFrames) {
          const nextStart = loadedRange ? loadedRange.end + 1 : Math.max(0, frame);
          const nextEnd = Math.min(nextStart + windowSize - 1, lastFrame);
          if (nextStart <= nextEnd && !isRangeAlreadyLoading(nextStart, nextEnd)) {
            chunkMutation.mutate({ start: nextStart, end: nextEnd });
            lastAnnoLoadTs.current = now;
          }
        }
      }
      const bulk = useBulkLinkStore.getState();
      if (bulk.active && bulk.projectId === Number(projectId) && bulk.mode === 'link' && bulk.rejected.length > 0) bulk.retryRejected();
    };
    const handlePlay = () => setIsPlaying(true);
    const handlePause = () => {
      setIsPlaying(false);
      sessionStorage.setItem("frameId", currentDisplayFrameRef.current.toString());
      const bulk = useBulkLinkStore.getState();
      if (bulk.active && bulk.projectId === Number(projectId) && bulk.rejected.length > 0) {
        // Re-check rejected candidates whenever playback is paused. This is
        // important for Bulk Link: candidates seen before the parent reaches
        // the end of the interval are rejected temporarily, then can be
        // selected once playback reaches that boundary.
        bulk.retryRejected();
      }
    };
    vid.addEventListener("timeupdate", handleTimeUpdate);
    vid.addEventListener("play", handlePlay);
    vid.addEventListener("pause", handlePause);
    vid.addEventListener("ended", handlePause);
    return () => {
      vid.removeEventListener("timeupdate", handleTimeUpdate);
      vid.removeEventListener("play", handlePlay);
      vid.removeEventListener("pause", handlePause);
      vid.removeEventListener("ended", handlePause);
    };
  }, [video, isPlaying, duration, mounted, projectId]);

  const allObjectIds = getAllObjectIds();

  const getAllObjectIdList = useCallback(() => {
    if (!uniqueIdsData) return [];
    return (uniqueIdsData.data?.objects ?? []).map(obj => obj.id).sort((a, b) => a - b);
  }, [uniqueIdsData]);

  const cycleSelectedObject = useCallback((position: 0 | 1) => {
    const allIds = getAllObjectIdList();
    if (allIds.length === 0) return;
    if (selectedObjects.length === 0) return;
    if (position === 1 && selectedObjects.length < 2) return;
    const currentObj = selectedObjects[position];
    const currentId = currentObj.object_id;
    const currentIndex = allIds.indexOf(currentId);
    if (currentIndex === -1) return;
    const nextIndex = (currentIndex + 1) % allIds.length;
    const nextId = allIds[nextIndex];
    const objData = uniqueIdsData?.data?.objects?.find(obj => obj.id === nextId);
    if (!objData) return;
    const jumpFrame = objData.start_frame;
    if (!projectId) return;
    objectMutation.mutate(
      { projectId, objectId: nextId, frameId: jumpFrame },
      {
        onSuccess: (meta) => {
          setSelectedObjects(prev => {
            const newSelection = [...prev];
            newSelection[position] = {
              object_id: nextId,
              frame_id: jumpFrame,
              start_frame: meta.data.start_frame,
              end_frame: meta.data.end_frame,
              is_inside: meta.data.is_inside,
            };
            return newSelection;
          });
          handleFrameJump(jumpFrame);
          safeToast({ title: `Switched ${position === 0 ? 'primary' : 'secondary'} object to ID ${nextId}`, duration: 1500 });
        },
        onError: () => safeToast({ title: `Failed to switch to object ${nextId}`, variant: "destructive", duration: 1500 }),
      }
    );
  }, [getAllObjectIdList, selectedObjects, uniqueIdsData, projectId, objectMutation, setSelectedObjects, handleFrameJump, safeToast]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!mounted) return;
    const keydownHandler = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const isDialogOpen = sessionStorage.getItem("dialogOpen") === "true";
      if (isDialogOpen) { return; }
      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) return;
      if (e.code === 'Tab') {
        if (selectedObjects.length > 0) { e.preventDefault(); cycleSelectedObject(0); }
      } else if (e.code === 'CapsLock') {
        if (selectedObjects.length === 2) { e.preventDefault(); cycleSelectedObject(1); }
      }
    };
    window.addEventListener('keydown', keydownHandler);
    return () => window.removeEventListener('keydown', keydownHandler);
  }, [mounted, selectedObjects.length, cycleSelectedObject]);

  const [showShortcutModal, setShowShortcutModal] = useState(false);
  const [showObjectSelection, setShowObjectSelection] = useState(false);
  const [showShortcutNumbers, setShowShortcutNumbers] = useState(true);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("apt.showShortcutNumbers");
      if (saved === "false") setShowShortcutNumbers(false);
    } catch {
      // Ignore storage access failures in restricted environments.
    }
  }, []);

  const toggleShortcutNumbers = useCallback(() => {
    setShowShortcutNumbers((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("apt.showShortcutNumbers", String(next));
      } catch {
        // Ignore storage access failures in restricted environments.
      }
      safeToast({
        title: next ? "Shortcut numbers shown" : "Shortcut numbers hidden",
        duration: 1200,
      });
      return next;
    });
  }, [safeToast]);
  const shortcuts = [
    // ===== NEW: General category with Refresh =====
    { category: "General", items: [
      { action: "Refresh Data", key: "Ctrl+R" },
      { action: "Toggle AI Assistant", key: "Q" },
      { action: "Undo", key: "Ctrl+Z" },
      { action: "Redo", key: "Ctrl+Y / Ctrl+Shift+Z" },
    ] },
    { category: "Playback", items: [
      { action: "Play / Pause", key: "Space / P" },
      { action: "Next Frame", key: "→" },
      { action: "Previous Frame", key: "←" },
      { action: "Increase / decrease playback speed", key: "Shift+↑ / Shift+↓" },
    ] },
    { category: "Navigation", items: [
      { action: "Jump +10 frames", key: "↑" },
      { action: "Jump -10 frames", key: "↓" },
      { action: "Go to Start", key: "S" },
      { action: "Go to End / select next link match", key: "E" },
      { action: "Next largest trajectory gap", key: "G" },
      { action: "Previous break boundary, then object start", key: "," },
      { action: "Next break boundary, then object end", key: "." },
      { action: "Previous start/end marker on timeline", key: "[" },
      { action: "Next start/end marker on timeline", key: "]" },
    ] },
    { category: "View", items: [
      { action: "Zoom In", key: "=" },
      { action: "Zoom Out", key: "-" },
      { action: "Toggle Trajectory", key: "T" },
      { action: "Auto-pan / fit two selected objects", key: "A" },
      { action: "Toggle BBox Scale 3×", key: "Z" },
      { action: "Toggle Skeleton", key: "K" },
      { action: "Toggle Suggestions", key: "Y" },
      { action: "Toggle Shortcut Numbers", key: "H" },
    ] },
    { category: "Selection", items: [
      { action: "Select as first object", key: "0-9" },
      { action: "Select as second object", key: "Ctrl+0-9" },
      { action: "Cycle first selected object", key: "Tab" },
      { action: "Cycle second selected object", key: "CapsLock" },
      { action: "Clear clip range / object selection", key: "Backspace" },
      { action: "Next page (if >10 objects)", key: "Shift" },
    ] },
    { category: "Panels", items: [
      { action: "Open ID Table", key: "M" },
      { action: "Open Shortcuts", key: "?" },
      { action: "Open Confusion Table", key: "C" },
      { action: "Toggle Object Selection", key: "O" },
    ] },
    {
      category: "Operations",
      items: [
        { action: "Capture Clip Start / End", key: "Ctrl+C" },
        { action: "Clip Selected Range", key: "X" },
        { action: "Link Objects", key: "L" },
        { action: "Swap Objects", key: "W" },
        { action: "Break Object", key: "F" },
        { action: "Delete Object", key: "D" },
        { action: "Interpolate", key: "I" },
        { action: "Recalculate Confusion", key: "R" },
        { action: "Confirm supported operation dialog", key: "Enter" },
      ]
    },
    { category: "Bulk operations", items: [
      { action: "Start / cancel Bulk Link", key: "B" },
      { action: "Start / cancel Bulk Delete", key: "V" },
      { action: "Apply active bulk action (once selection is ready)", key: "Enter" },
      { action: "End bulk range", key: "Ctrl+C" },
      { action: "Remove last selected bulk object", key: "Backspace" },
      { action: "Add visible object to bulk selection", key: "1–9, 0 / Click" },
      { action: "Last bulk object's start / end", key: "S / E" },
    ] },
    { category: "Suggestions", items: [
      { action: "Show / hide suggestions", key: "Y" },
      { action: "Select top continuation at object end", key: "E" },
      { action: "Link selected object to top continuation", key: "L" },
      { action: "Choose another trajectory or clip suggestion", key: "Click suggestion" },
    ] },
  ];

  const openUniqueIdsPopup = useCallback(() => {
    if (!projectId) return;
    const url = `/popup/unique-ids?projectId=${projectId}`;
    const features = "width=1000,height=700,resizable=yes,scrollbars=yes";
    window.open(url, "_blank", features);
  }, [projectId]);

  const openConfusionPopup = useCallback(() => {
    if (!projectId) return;
    const url = `/popup/confusion?projectId=${projectId}`;
    const features = "width=1200,height=700,resizable=yes,scrollbars=yes";
    window.open(url, "_blank", features);
  }, [projectId]);

  const loadLinkingSuggestions = useCallback((
    selectedObjectId: number,
    breakStart: number,
    breakEnd: number,
    objectStart?: number,
  ) => {
    if (!projectId) return;
    // A break at frame 0/the object's first frame has no preceding segment to link.
    if (breakStart <= 0 || (objectStart !== undefined && breakStart <= objectStart)) {
      suggestionRequestIdRef.current += 1;
      setLinkingSuggestions(null);
      setAreLinkingSuggestionsLoading(false);
      return;
    }
    const requestId = ++suggestionRequestIdRef.current;
    setAreLinkingSuggestionsLoading(true);
    setLinkingSuggestions({ selectedObjectId, breakStart, breakEnd, items: [] });
    getTrajectoryLinkingSuggestions(projectId, {
      object_id: selectedObjectId,
      break_start: breakStart,
      break_end: breakEnd,
      limit: 5,
    })
      .then(items => {
        if (suggestionRequestIdRef.current !== requestId) return;
        setLinkingSuggestions({ selectedObjectId, breakStart, breakEnd, items });
      })
      .catch((error: Error) => {
        if (suggestionRequestIdRef.current !== requestId) return;
        setLinkingSuggestions(null);
        safeToast({
          title: "Could not load linking suggestions",
          description: error.message,
          variant: "destructive",
          duration: 1800,
        });
      })
      .finally(() => {
        if (suggestionRequestIdRef.current === requestId) {
          setAreLinkingSuggestionsLoading(false);
        }
      });
  }, [projectId, safeToast]);

  useEffect(() => {
    const selectedObjectId = selectedObjects[0]?.object_id;
    if (linkingSuggestions && linkingSuggestions.selectedObjectId !== selectedObjectId) {
      suggestionRequestIdRef.current += 1;
      setLinkingSuggestions(null);
      setAreLinkingSuggestionsLoading(false);
    }
  }, [selectedObjects, linkingSuggestions]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || !event.data) return;
      if (event.data.type === "UNIQUE_SELECT") {
        const { frame } = event.data;
        if (frame !== undefined) handleFrameJump(frame);
      } else if (event.data.type === "CONFUSION_JUMP") {
        const { frame, objectId, projectId: sourceProjectId } = event.data;
        if (sourceProjectId !== Number(projectId) || !Number.isInteger(frame) || frame < 0) return;
        handleFrameJump(frame);
        if (Number.isInteger(objectId) && objectId >= 0) {
          pendingConfusionPanRef.current = { frame, objectId };
          setSelectedObjects([{ object_id: objectId, frame_id: frame }]);
        }
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [handleFrameJump, projectId, setSelectedObjects]);

  useEffect(() => {
    if (!mounted) return;
    const handler = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const isDialogOpen = sessionStorage.getItem("dialogOpen") === "true";
      if (isDialogOpen) {return;}
      if (!video) return;
      const activeEl = document.activeElement;
      const isInputFocused = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || (activeEl as HTMLElement).isContentEditable);

      const bulk = useBulkLinkStore.getState();
      const isBulkNavigation = bulk.active && bulk.projectId === Number(projectId);
      const bulkNavigationObject = isBulkNavigation
        ? bulk.objects.find(object => object.object_id === bulk.selectionOrder[bulk.selectionOrder.length - 1])
        : undefined;
      const breakNavigationObject = isBulkNavigation ? bulkNavigationObject : selectedObjects[0];
      if (isBulkNavigation && (e.code === "Comma" || e.code === "Period")) {
        if (isInputFocused || e.ctrlKey || e.altKey || e.metaKey) return;
        if (bulk.busy) {
          e.preventDefault();
          return;
        }
        if (!bulkNavigationObject) {
          e.preventDefault();
          safeToast({ title: bulk.pending.length ? "Loading selected object's range…" : "Select an object for the bulk operation", duration: 1500 });
          return;
        }
      }
      if (bulk.active && bulk.projectId === Number(projectId) && (e.code === "KeyS" || e.code === "KeyE")) {
        if (isInputFocused || e.ctrlKey || e.altKey || e.metaKey) return;
        e.preventDefault();
        const latestId = bulk.selectionOrder[bulk.selectionOrder.length - 1];
        const latest = bulk.objects.find(object => object.object_id === latestId);
        if (latest) {
          handleFrameJump(e.code === "KeyS" ? latest.start_frame : latest.end_frame);
        } else {
          safeToast({ title: bulk.pending.length ? "Loading selected object's range…" : "Select an object for the bulk operation", duration: 1500 });
        }
        return;
      }

      if (e.key === "Backspace" && isBulkNavigation) {
        if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
            isInputFocused || activeEl?.tagName === 'SELECT' || document.querySelector('[role="dialog"]')) return;
        e.preventDefault();
        if (bulk.busy) return;
        const lastSelectedId = [...bulk.selectionOrder].reverse()
          .find(id => bulk.objects.some(object => object.object_id === id));
        if (lastSelectedId !== undefined) bulk.remove(lastSelectedId);
        return;
      }

      if (e.key === "Backspace") {
        if (isInputFocused) return;
        e.preventDefault();
        if (clipStartFrame !== null) {
          setClipStartFrame(null);
          setClipEndFrame(null);
          safeToast({ title: "Clip range cleared", duration: 1000 });
          return;
        }
        if (selectedObjects.length === 2) {
          setSelectedObjects(prev => prev.slice(0, 1));
          safeToast({ title: "Cleared second object", duration: 1000 });
        } else if (selectedObjects.length === 1) {
          setSelectedObjects([]);
          safeToast({ title: "Cleared all selected objects", duration: 1000 });
        }
        return;
      }

      const key = e.key;
      if (/^[0-9]$/.test(key) && !e.altKey && !e.metaKey) {
        if (isInputFocused) return;
        e.preventDefault();
        const numeric = parseInt(key, 10);
        const idx = numeric === 0 ? 9 : numeric - 1;
        let effectivePage = objectPage;
        const pageStart = effectivePage * pageSize;
        const targetIndex = pageStart + idx;
        if (targetIndex < objectsInCurrentFrame.length) {
          const targetObj = objectsInCurrentFrame[targetIndex];
          const slot = e.ctrlKey ? 1 : 0;
          selectObjectForSlot(targetObj.id, slot);
        } else if (objectsInCurrentFrame.length > 0) {
          safeToast({ title: `No object assigned to key ${key} on this page`, duration: 1000 });
        }
        return;
      }

      if (e.key === "Shift" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (totalPages > 1) {
          setObjectPage(prev => (prev + 1) % totalPages);
          safeToast({ title: `Page ${((objectPage+1) % totalPages) + 1} of ${totalPages}`, duration: 1000 });
        }
        return;
      }

      switch (e.code) {
        case "Space": case "KeyP": e.preventDefault(); togglePlayPause(); break;
        case "ArrowLeft": e.preventDefault(); handleFrameStep(-1); break;
        case "ArrowRight": e.preventDefault(); handleFrameStep(1); break;
        case "ArrowUp": e.preventDefault(); if (e.shiftKey) setPlaybackRate(r => Math.min(16, +(r+0.1).toFixed(2))); else handleFrameStep(10); break;
        case "ArrowDown": e.preventDefault(); if (e.shiftKey) setPlaybackRate(r => Math.max(MIN_PLAYBACK_RATE, +(r-0.1).toFixed(2))); else handleFrameStep(-10); break;
        case "Equal": e.preventDefault(); handleZoomIn(); break;
        case "Minus": e.preventDefault(); handleZoomOut(); break;
        case "KeyT": e.preventDefault(); setShowTrajectory(p => !p); break;
        case "KeyA": e.preventDefault(); setAutoPanEnabled(p => !p); safeToast({ title: `Auto-pan ${!autoPanEnabled ? "enabled" : "disabled"}`, duration: 1000 }); break;
        case "KeyZ":
          e.preventDefault();
          setBboxScale(prev => {
            const newScale = prev === 1 ? 3 : 1;
            safeToast({ title: `Bounding box scale: ${newScale}×`, duration: 1000 });
            return newScale;
          });
          break;
        case "KeyK":
          e.preventDefault();
          setShowSkeleton(prev => {
            const newState = !prev;
            safeToast({ title: `Skeleton ${newState ? "ON" : "OFF"}`, duration: 1000 });
            return newState;
          });
          break;
        case "KeyY":
          e.preventDefault();
          setShowSuggestions(prev => {
            const newState = !prev;
            safeToast({ title: `Suggestions ${newState ? "ON" : "OFF"}`, duration: 1000 });
            return newState;
          });
          break;
        case "KeyS": e.preventDefault(); if(selectedObjects.length) { const obj = selectedObjects[selectedObjects.length-1]; if(obj.start_frame !== undefined) handleFrameJump(obj.start_frame); else safeToast({ title: "Start frame not available", duration: 1500 }); } else safeToast({ title: "No object selected", duration: 1500 }); break;
        case "KeyE": {
          e.preventDefault();
          if (!selectedObjects.length) {
            safeToast({ title: "No object selected", duration: 1500 });
            break;
          }
          const obj = selectedObjects.length === 1
            ? selectedObjects[0]
            : selectedObjects[selectedObjects.length - 1];
          if (obj.end_frame === undefined) {
            safeToast({ title: "End frame not available", duration: 1500 });
            break;
          }
          if (selectedObjects.length === 1) {
            const candidate = nextFrameLinkMatches[0];
            if (candidate) {
              pendingEndMatchObjectRef.current = null;
              setSelectedObjects([
                obj,
                {
                  object_id: candidate.id,
                  frame_id: candidate.start_frame,
                  start_frame: candidate.start_frame,
                  end_frame: candidate.end_frame,
                },
              ]);
              safeToast({
                title: `Object ${candidate.id} selected for linking`,
                description: `Top next match · starts at frame ${candidate.start_frame}`,
                duration: 1800,
              });
            } else {
              pendingEndMatchObjectRef.current = obj.object_id;
            }
          } else {
            pendingEndMatchObjectRef.current = null;
          }
          handleFrameJump(obj.end_frame);
          break;
        }
        case "KeyG": {
          if (isInputFocused || e.ctrlKey || e.altKey || e.metaKey) break;
          e.preventDefault();
          if (selectedObjects.length !== 1) {
            safeToast({ title: "Select one object to browse its gaps", duration: 1500 });
            break;
          }
          if (areTrajectoryGapsLoading) {
            safeToast({ title: "Trajectory gaps are still loading", duration: 1200 });
            break;
          }
          if (trajectoryGaps.length === 0) {
            safeToast({ title: "No trajectory gaps found", duration: 1500 });
            break;
          }
          const gapIndex = trajectoryGapIndexRef.current % trajectoryGaps.length;
          const gap = trajectoryGaps[gapIndex];
          trajectoryGapIndexRef.current = (gapIndex + 1) % trajectoryGaps.length;
          setActiveTrajectoryGap(gap);
          handleFrameJump(gap.start_frame);
          safeToast({
            title: `Gap ${gapIndex + 1} of ${trajectoryGaps.length} · ${gap.gap} frames`,
            description: `${gap.start_frame} → ${gap.end_frame}`,
            duration: 1800,
          });
          break;
        }
        case "Period": {
          if (isInputFocused || e.ctrlKey || e.altKey || e.metaKey) break;
          e.preventDefault();
          const selected = breakNavigationObject;
          if (!selected || !projectId) {
            safeToast({ title: "Select an object to find its next break", duration: 1500 });
            break;
          }
          if (isBreakNavigationPendingRef.current) break;
          if (breakNavigationObjectRef.current !== selected.object_id) {
            breakNavigationHistoryRef.current = [];
            breakNavigationObjectRef.current = selected.object_id;
            activeBreakRef.current = null;
          }
          const activeBreak = activeBreakRef.current;
          if (
            activeBreak?.selectedObjectId === selected.object_id &&
            currentFrame >= activeBreak.breakStart - 1 &&
            currentFrame < activeBreak.breakEnd
          ) {
            const objectEnd = selected.end_frame;
            const breakAfterFrame = objectEnd === undefined
              ? activeBreak.breakEnd + 1
              : Math.min(activeBreak.breakEnd + 1, objectEnd);
            breakNavigationHistoryRef.current.push(currentFrame);
            handleBreakNavigationJump(breakAfterFrame);
            safeToast({
              title: `After break: ${breakAfterFrame}`,
              description: `Range ${activeBreak.breakStart}–${activeBreak.breakEnd}`,
              duration: 1500,
            });
            break;
          }
          isBreakNavigationPendingRef.current = true;
          const breakSearchFrame = activeBreak?.selectedObjectId === selected.object_id &&
            currentFrame >= activeBreak.breakEnd
            ? currentFrame + 1
            : currentFrame;
          getNextBreak(projectId, selected.object_id, breakSearchFrame)
            .then(nextBreak => {
              if (isBulkNavigation) {
                const latestBulk = useBulkLinkStore.getState();
                if (latestBulk.generation !== bulk.generation || latestBulk.busy ||
                  latestBulk.selectionOrder[latestBulk.selectionOrder.length - 1] !== selected.object_id) return;
              }
              activeBreakRef.current = {
                selectedObjectId: selected.object_id,
                breakStart: nextBreak.break_start,
                breakEnd: nextBreak.break_end,
              };
              loadLinkingSuggestions(
                selected.object_id,
                nextBreak.break_start,
                nextBreak.break_end,
                selected.start_frame,
              );
              const objectStart = selected.start_frame ?? 0;
              const breakBeforeFrame = Math.max(objectStart, nextBreak.break_start - 1);
              if (breakBeforeFrame !== currentFrame) {
                breakNavigationHistoryRef.current.push(currentFrame);
              }
              handleBreakNavigationJump(breakBeforeFrame);
              safeToast({
                title: `Before break: ${breakBeforeFrame}`,
                description: `Object ${nextBreak.object_id} · Range ${nextBreak.break_start}–${nextBreak.break_end}`,
                duration: 1800,
              });
            })
            .catch((error: Error) => {
              if (isBulkNavigation) {
                const latestBulk = useBulkLinkStore.getState();
                if (latestBulk.generation !== bulk.generation || latestBulk.busy ||
                  latestBulk.selectionOrder[latestBulk.selectionOrder.length - 1] !== selected.object_id) return;
              }
              const objectEnd = selected.end_frame;
              const hasNoMoreBreaks = error instanceof NextBreakError && error.status === 404;
              if (hasNoMoreBreaks && objectEnd !== undefined && currentFrame !== objectEnd) {
                if (activeBreakRef.current?.selectedObjectId === selected.object_id) {
                  breakNavigationHistoryRef.current.push(currentFrame);
                }
                activeBreakRef.current = null;
                handleBreakNavigationJump(objectEnd);
                safeToast({
                  title: `Object end: ${objectEnd}`,
                  description: `No more breaks for object ${selected.object_id}`,
                  duration: 1800,
                });
                return;
              }
              safeToast({
                title: hasNoMoreBreaks ? "Break navigation complete" : "Break navigation failed",
                description: error.message,
                variant: hasNoMoreBreaks ? "default" : "destructive",
                duration: 1800,
              });
            })
            .finally(() => { isBreakNavigationPendingRef.current = false; });
          break;
        }
        case "Comma": {
          if (isInputFocused || e.ctrlKey || e.altKey || e.metaKey) break;
          e.preventDefault();
          const selected = breakNavigationObject;
          if (!selected) {
            safeToast({ title: "Select an object to navigate its breaks", duration: 1500 });
            break;
          }
          if (isBreakNavigationPendingRef.current) break;
          if (breakNavigationObjectRef.current !== selected.object_id) {
            breakNavigationHistoryRef.current = [];
            breakNavigationObjectRef.current = selected.object_id;
            activeBreakRef.current = null;
          }
          const previousFrame = breakNavigationHistoryRef.current.pop();
          if (previousFrame === undefined) {
            if (selected.start_frame === undefined) {
              safeToast({ title: "Start frame not available", duration: 1500 });
              break;
            }
            activeBreakRef.current = null;
            handleBreakNavigationJump(selected.start_frame);
            safeToast({
              title: `Object start: ${selected.start_frame}`,
              description: `No previous break for object ${selected.object_id}`,
              duration: 1500,
            });
            break;
          }
          handleBreakNavigationJump(previousFrame);
          break;
        }
        case "BracketLeft":
        case "BracketRight": {
          if (isInputFocused || e.ctrlKey || e.altKey || e.metaKey) break;
          e.preventDefault();
          const boundaryFrames = Array.from(new Set(
            (uniqueIdsData?.data?.objects ?? []).flatMap(object => [
              object.start_frame,
              object.end_frame,
            ])
          )).sort((a, b) => a - b);
          const targetFrame = e.code === "BracketLeft"
            ? [...boundaryFrames].reverse().find(frame => frame < currentFrame)
            : boundaryFrames.find(frame => frame > currentFrame);

          if (targetFrame === undefined) {
            safeToast({
              title: e.code === "BracketLeft" ? "No previous timeline marker" : "No next timeline marker",
              duration: 1400,
            });
            break;
          }

          handleFrameJump(targetFrame);
          safeToast({
            title: `Timeline boundary: frame ${targetFrame}`,
            description: e.code === "BracketLeft" ? "Previous start/end marker" : "Next start/end marker",
            duration: 1200,
          });
          break;
        }
        case "KeyM": e.preventDefault(); openUniqueIdsPopup(); break;
        case "KeyC":
          if (!e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
            e.preventDefault();
            openConfusionPopup();
          }
          break;
        case "Slash": e.preventDefault(); setShowShortcutModal(prev => !prev); break;
        case "KeyO": e.preventDefault(); setShowObjectSelection(prev => !prev); break;
        case "KeyH":
          if (!e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
            e.preventDefault();
            toggleShortcutNumbers();
          }
          break;
      }
    };
    // Capture navigation keys before focused timeline controls can consume
    // them. Editable fields and dialogs are still excluded above.
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [video, togglePlayPause, handleSkip, handleFrameStep, handleZoomIn, handleZoomOut, selectedObjects, handleFrameJump, handleBreakNavigationJump, safeToast, mounted, autoPanEnabled, openUniqueIdsPopup, openConfusionPopup, objectsInCurrentFrame, objectPage, totalPages, pageSize, selectObjectForSlot, bboxScale, clipStartFrame, setClipStartFrame, setClipEndFrame, currentFrame, projectId, loadLinkingSuggestions, nextFrameLinkMatches, setSelectedObjects, areTrajectoryGapsLoading, trajectoryGaps, uniqueIdsData, toggleShortcutNumbers]);

  // shortcutMap based on currentPageObjects
  const shortcutMap = useMemo(() => {
    const map = new Map<number, string>();
    currentPageObjects.forEach((obj, idx) => {
      const key = idx === 9 ? '0' : (idx + 1).toString();
      map.set(obj.id, key);
    });
    return map;
  }, [currentPageObjects]);

  if (!mounted || !originalFpsLoadedRef.current) {
    return (
      <div className="flex flex-col gap-2 w-full h-full">
        <Card className="flex flex-col border rounded-[7px] overflow-hidden p-2 h-full">
          <div className="relative flex items-center justify-center mb-2 w-full h-full bg-black rounded-lg">
            <div className="text-center">
              <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-blue-500 mb-4 mx-auto"></div>
              <p className="text-white text-lg font-semibold">Loading video player...</p>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <>
      {/* ===== EXPORT LOADING OVERLAY ===== */}
      {isExporting && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center">
          <div className="bg-white rounded-lg px-6 py-4 flex items-center gap-3 shadow-lg">
            <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
            <span className="text-sm font-medium">Exporting TRK file…</span>
          </div>
        </div>
      )}

      {/* ===== NEW: UNDO/REDO LOADING OVERLAY ===== */}
      {isUndoRedoLoading && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center">
          <div className="bg-white rounded-lg px-6 py-4 flex items-center gap-3 shadow-lg">
            <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
            <span className="text-sm font-medium">Processing undo/redo…</span>
          </div>
        </div>
      )}

      {/* Main container – full viewport, no scroll */}
      <div ref={rootContainerRef} className="h-full min-h-0 overflow-hidden flex flex-col gap-1 p-2 bg-slate-100">
        <Card className="flex-1 flex flex-col border rounded-[7px] overflow-hidden p-2 min-h-0">
          {/* Video container – takes all remaining vertical space */}
          <div
            data-system-guide="video-canvas"
            ref={videoContainerRef}
            className="relative flex items-center justify-center w-full bg-black rounded-lg flex-1 min-h-0 overflow-hidden"
          >
            <div className="absolute top-2 left-2 z-50 text-xs">
              <div className="rounded bg-black/80 px-2 py-1 font-mono text-green-400">
                FPS: {stableFpsRef.current} | Frame: {currentFrame} | Time: {currentTime.toFixed(3)}s
                {pendingFrameVisual !== null && ` | PENDING: ${pendingFrameVisual}`}
                {isLoadingAnnotations && " | LOADING"}
                {autoPanEnabled && selectedObjects.length > 0 && (selectedObjects.length === 2 || currentZoom > 1.1) && " | AUTO-PAN"}
                {bboxScale !== 1 && ` | BBox ${bboxScale}×`}
                {autoInterpolation && " | AUTO-INTERP"}
                {isSeekingRef.current && " | SEEKING"}
              </div>
              {showSuggestions && !isBulkSelectionActive && linkingSuggestions &&
                currentFrame >= linkingSuggestions.breakStart &&
                currentFrame < linkingSuggestions.breakEnd && (
                  <div className="mt-2 w-72 rounded-xl border border-white/10 bg-black/75 px-3 py-2 font-sans text-white shadow-md">
                    <div className="mb-1.5 text-xs font-semibold text-white">
                      Top Matches
                    </div>
                    {areLinkingSuggestionsLoading ? (
                      <div className="text-slate-400">Loading...</div>
                    ) : linkingSuggestions.items.length > 0 ? (
                      <div className="space-y-0.5">
                        {linkingSuggestions.items.slice(0, 5).map((suggestion, index) => {
                          const isSelectedMatch = selectedObjects[1]?.object_id === suggestion.object_id;
                          return (
                            <button
                          key={`${suggestion.object_id}-${index}`}
                              type="button"
                              aria-label={`Select object ${suggestion.object_id} as Object 2`}
                              aria-pressed={isSelectedMatch}
                              disabled={objectMutation.isPending}
                              onClick={() => selectObjectForSlot(suggestion.object_id, 1)}
                              className={`grid w-full grid-cols-[2rem_1fr_auto] items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/20 disabled:cursor-wait ${
                                isSelectedMatch
                                  ? "bg-white/25 text-white"
                                  : index === 0
                                    ? "bg-white/15 text-white"
                                    : "text-white/85"
                              }`}
                            >
                              <span className="text-white/55">{String(index + 1).padStart(2, "0")}</span>
                              <span>{suggestion.object_id}</span>
                              <span>{(suggestion.score * 100).toFixed(1)}%</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="text-slate-400">None found</div>
                    )}
                  </div>
                )}
              {showSuggestions && visibleNextFrameLinkMatches.length > 0 && !(
                !isBulkSelectionActive && linkingSuggestions &&
                currentFrame >= linkingSuggestions.breakStart &&
                currentFrame < linkingSuggestions.breakEnd
              ) && (
                <div className="mt-2 w-72 rounded-xl border border-white/10 bg-black/75 px-3 py-2 font-sans text-white shadow-md">
                  <div className="mb-1.5 text-xs font-semibold text-white">Next Link Matches</div>
                  <div className="space-y-0.5">
                    {visibleNextFrameLinkMatches.map((candidate, index) => {
                      const isSelectedMatch = !isBulkLinkActive && selectedObjects[1]?.object_id === candidate.id;
                      return (
                        <button
                          key={candidate.id}
                          type="button"
                          aria-label={isBulkLinkActive ? `Add object ${candidate.id} to bulk link` : `Select object ${candidate.id} as Object 2`}
                          aria-pressed={isSelectedMatch}
                          disabled={isBulkLinkActive && bulkSelection.busy}
                          onClick={() => {
                            if (isBulkLinkActive) {
                              void bulkSelection.select(Number(projectId), candidate.id, candidate.start_frame);
                              return;
                            }
                            const primaryObject = selectedObjects[0];
                            if (!primaryObject) return;
                            setSelectedObjects([
                              primaryObject,
                              {
                                object_id: candidate.id,
                                frame_id: candidate.start_frame,
                                start_frame: candidate.start_frame,
                                end_frame: candidate.end_frame,
                              },
                            ]);
                            safeToast({
                              title: `Object ${candidate.id} selected for linking`,
                              description: `Starts at frame ${candidate.start_frame}`,
                              duration: 1500,
                            });
                          }}
                          className={`grid w-full grid-cols-[2rem_1fr_auto] items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/20 ${
                            isSelectedMatch
                              ? "bg-white/25 text-white"
                              : index === 0
                                ? "bg-white/15 text-white"
                                : "text-white/85"
                          }`}
                        >
                          <span className="text-white/55">{String(index + 1).padStart(2, "0")}</span>
                          <span>ID {candidate.id}</span>
                          <span>Frame {candidate.start_frame}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-1.5 text-[11px] text-white/60">{isBulkLinkActive ? 'Add matches, then press Enter to bulk link' : 'Select a match, then press L to link'}</div>
                </div>
              )}
              {showSuggestions && selectedObjects.length === 1 && (areClipSuggestionsLoading || clipSuggestions.length > 0) && (
                <div className="mt-2 w-72 rounded-xl border border-white/10 bg-black/75 px-3 py-2 font-sans text-white shadow-md">
                  <div className="mb-1.5 text-xs font-semibold">Clip Suggestions</div>
                  {areClipSuggestionsLoading ? (
                    <div className="text-white/60">Analyzing trajectory…</div>
                  ) : (
                    <div className="space-y-0.5">
                      {clipSuggestions.map((suggestion, index) => (
                        <button
                          key={`${suggestion.start_frame}-${suggestion.end_frame}`}
                          type="button"
                          className={`grid w-full grid-cols-[2rem_1fr_auto] items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/20 ${
                            index === 0 ? "bg-white/15 text-white" : "text-white/85"
                          }`}
                          onClick={() => {
                            setClipStartFrame(suggestion.start_frame);
                            setClipEndFrame(suggestion.end_frame);
                            handleFrameJump(suggestion.peak_frame);
                            safeToast({
                              title: `Clip range ${suggestion.start_frame}–${suggestion.end_frame} selected`,
                              description: `Peak movement at frame ${suggestion.peak_frame}`,
                              duration: 1600,
                            });
                          }}
                        >
                          <span className="text-white/50">{String(index + 1).padStart(2, "0")}</span>
                          <span>{suggestion.start_frame}–{suggestion.end_frame}</span>
                          <span>{(suggestion.score * 100).toFixed(1)}%</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="mt-1.5 text-[11px] text-white/55">Select a range to preview its peak frame</div>
                </div>
              )}
            </div>
            
            {/* ===== UPDATED: Annotation loading indicator (top‑right corner) ===== */}
            {isLoadingAnnotations && !isFrameStepSequenceRef.current && (
              <div className="absolute top-2 right-2 bg-black/80 text-white px-3 py-1.5 rounded-md flex items-center gap-2 z-50 text-xs">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading annotations…</span>
              </div>
            )}

            <Stage 
              ref={stageRef} 
              width={stageWidth} 
              height={stageHeight} 
              scaleX={stageScale.x} 
              scaleY={stageScale.y} 
              x={stagePos.x} 
              y={stagePos.y} 
              onWheel={handleWheel} 
              onMouseDown={handleMouseDown} 
              onMouseMove={handleMouseMove} 
              onMouseUp={handleMouseUp} 
              onMouseLeave={handleMouseLeave} 
              onContextMenu={handleContextMenu} 
              onTouchMove={handleTouchMove} 
              onTouchEnd={handleTouchEnd}
              onTouchCancel={handleTouchCancel}
              draggable={false}
            >
              <Layer ref={layerRef}>
                {video && (
                  <KonvaImage 
                    image={video} 
                    x={offsetX} 
                    y={offsetY} 
                    width={displayWidth} 
                    height={displayHeight} 
                    listening={false} 
                  />
                )}
                {bulkSelectionRect && (
                  <Rect
                    x={Math.min(bulkSelectionRect.startX, bulkSelectionRect.endX)}
                    y={Math.min(bulkSelectionRect.startY, bulkSelectionRect.endY)}
                    width={Math.abs(bulkSelectionRect.endX - bulkSelectionRect.startX)}
                    height={Math.abs(bulkSelectionRect.endY - bulkSelectionRect.startY)}
                    fill={bulkSelection.mode === "delete" ? "rgba(220, 38, 38, 0.16)" : "rgba(13, 148, 136, 0.18)"}
                    stroke={bulkSelection.mode === "delete" ? "#b91c1c" : "#0f766e"}
                    strokeWidth={2 / currentZoom}
                    dash={[8 / currentZoom, 5 / currentZoom]}
                    listening={false}
                  />
                )}
                {showTrajectory && allObjectIds.map(oid => {
                  const points = getTrajectoryPointsUpToCurrent(oid, currentFrame);
                  if(points.length < 2) return null;
                  return (
                    <Line 
                      key={`traj-${oid}`} 
                      points={points.map((p,i)=> i%2===0 ? mapX(p) : mapY(p))} 
                      stroke={getObjectColor(oid)} 
                      strokeWidth={getTrajectoryWidth()} 
                      opacity={0.6} 
                      lineCap="round" 
                      lineJoin="round" 
                    />
                  );
                })}
                {Array.from(annotationMap.values())
                  .filter(a => a.frame_id === currentFrame)
                  .map((a, annotationIndex) => {
                  const color = getObjectColor(a.object_id);
                  const isSelected = bulkSelection.active && bulkSelection.projectId === Number(projectId)
                    ? bulkSelection.objects.some(obj => obj.object_id === a.object_id)
                    : selectedObjects.some(obj => obj.object_id === a.object_id);
                  const xs = a.coordinates.map(([x])=>mapX(x));
                  const ys = a.coordinates.map(([,y])=>mapY(y));
                  const minX = Math.min(...xs), minY = Math.min(...ys), maxX = Math.max(...xs), maxY = Math.max(...ys);
                  const boxWidth = maxX-minX, boxHeight = maxY-minY;
                  const boxLeft = (minX + maxX) / 2 - (boxWidth / 2) * bboxScale - 5;
                  const boxTop = (minY + maxY) / 2 - (boxHeight / 2) * bboxScale - 5;
                  const labelBottom = boxTop - getBBoxStrokeWidth() / 2 - getLabelOffset();
                  const shortcutKey = shortcutMap.get(a.object_id);
                  const labelText = `${a.object_id}${!isPlaying && showShortcutNumbers && shortcutKey ? ` : (${shortcutKey})` : ''}`;

                  const mappedCoords = a.coordinates.map(([x, y]) => ({
                    x: mapX(x),
                    y: mapY(y),
                  }));

                  return (
                    <Group 
                      key={`${a.object_id}-${a.frame_id}-${annotationIndex}`}
                      onMouseDown={(e) => {
                        const bulk = useBulkLinkStore.getState();
                        if (bulk.active && bulk.mode === "link" && bulk.projectId === Number(projectId)) {
                          e.cancelBubble = true;
                          if (!bulk.busy) void bulk.select(Number(projectId), a.object_id, currentFrame, "manual");
                        }
                      }}
                      onClick={(e) => {
                        const objectId = a.object_id;
                        const bulk = useBulkLinkStore.getState();
                        if (bulk.active && bulk.projectId === Number(projectId)) {
                          void bulk.select(Number(projectId), objectId, currentFrame);
                          return;
                        }
                        // Check if this object is already selected
                        const existingIndex = selectedObjects.findIndex(obj => obj.object_id === objectId);
                        if (existingIndex !== -1) {
                          // Remove it from selection
                          setSelectedObjects(prev => prev.filter((_, idx) => idx !== existingIndex));
                          safeToast({ title: `Object ${objectId} removed from selection`, duration: 1500 });
                          return;
                        }
                        // Not selected, add it to the appropriate slot
                        const slot = e.evt.ctrlKey ? 1 : 0;
                        selectObjectForSlot(objectId, slot);
                      }}
                    >
                      {showSkeleton && skeletonGraph.length > 0 && (
                        <>
                          {skeletonGraph.map(([idx1, idx2], edgeIndex) => {
                            if (idx1 < mappedCoords.length && idx2 < mappedCoords.length) {
                              const p1 = mappedCoords[idx1];
                              const p2 = mappedCoords[idx2];
                              return (
                                <Line
                                  key={`skeleton-${a.object_id}-${a.frame_id}-${edgeIndex}`}
                                  points={[p1.x, p1.y, p2.x, p2.y]}
                                  stroke={color}
                                  strokeWidth={getSkeletonWidth()}
                                  opacity={0.8}
                                  lineCap="round"
                                  lineJoin="round"
                                />
                              );
                            }
                            return null;
                          })}
                        </>
                      )}

                      {a.coordinates.map(([x, y], idx) => (
                        <Circle 
                          key={`circle-${a.object_id}-${a.frame_id}-${idx}`}
                          x={mapX(x)} 
                          y={mapY(y)} 
                          radius={getCircleRadius()} 
                          fill={color} 
                        />
                      ))}

                      <Line
                        points={[
                          boxLeft, labelBottom,
                          (minX + maxX) / 2, (minY + maxY) / 2,
                        ]}
                        stroke={color}
                        strokeWidth={1 / currentZoom}
                        dash={[3 / currentZoom, 3 / currentZoom]}
                        opacity={0.75}
                        listening={false}
                      />

                      <Text 
                        x={boxLeft}
                        y={labelBottom - getIdFontSize()}
                        text={labelText}
                        fontSize={getIdFontSize()} 
                        fill={color} 
                        fontStyle="bold" 
                        shadowColor="transparent"
                      />

                      {isSelected && (() => {
                        const halfWidth = (boxWidth / 2) * bboxScale;
                        const halfHeight = (boxHeight / 2) * bboxScale;
                        const pad = 5;
                        return (
                          <Rect 
                            x={boxLeft}
                            y={boxTop}
                            width={halfWidth * 2 + 2 * pad} 
                            height={halfHeight * 2 + 2 * pad} 
                            stroke={color} 
                            strokeWidth={getBBoxStrokeWidth()} 
                            cornerRadius={4} 
                            dash={[6,4]} 
                          />
                        );
                      })()}
                    </Group>
                  );
                })}
              </Layer>
            </Stage>
            
            {showObjectSelection && objectsInCurrentFrame.length > 0 && (
              <div className="absolute bottom-20 left-2 bg-black/80 text-white p-3 rounded-lg z-50 backdrop-blur-sm pointer-events-none">
                <div className="text-xs font-mono mb-2">
                  Visible objects ({objectPage+1}/{totalPages || 1})
                  {totalPages > 1 && (
                    <span className="ml-2 text-yellow-400">
                      (Press <kbd>Shift</kbd> to cycle pages – {totalPages - (objectPage+1)} page{totalPages - (objectPage+1) > 1 ? 's' : ''} remaining)
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  <div className="font-bold text-yellow-300 text-xs">Key</div>
                  <div className="font-bold text-yellow-300 text-xs">Object</div>
                  {currentPageObjects.map((obj, idx) => {
                    const keyLabel = idx === 9 ? '0' : (idx+1).toString();
                    return (
                      <React.Fragment key={obj.id}>
                        <div className="font-mono font-bold text-yellow-300">{keyLabel}</div>
                        <div className="flex items-center gap-2">
                          <div className="w-3 h-3 rounded-full" style={{ backgroundColor: obj.color }} />
                          <span>ID {obj.id}</span>
                        </div>
                      </React.Fragment>
                    );
                  })}
                </div>
                {totalPages > 1 && (
                  <div className="text-[10px] text-gray-400 mt-2 text-center">
                    Press <kbd>Shift</kbd> to go to next page ({totalPages - (objectPage+1)} page{totalPages - (objectPage+1) > 1 ? 's' : ''} left)
                  </div>
                )}
                <div className="text-[10px] text-yellow-400 mt-2 text-center">
                  💡 <kbd>Ctrl</kbd>+0-9: select as second object
                </div>
              </div>
            )}

            {zoomIndicatorVisible && (
              <div className="absolute bottom-3 right-3 bg-white/90 backdrop-blur-md border border-slate-200 shadow-lg text-slate-700 px-3 py-1 rounded-xl text-sm font-medium transition-opacity duration-300">
                {(stageScale.x*100).toFixed(0)}%
              </div>
            )}

            {showTrajectoryLengths && (
              <div className="absolute right-3 top-16 z-40 flex max-h-[70%] w-80 flex-col overflow-hidden rounded-xl border border-white/10 bg-black/80 p-3 font-sans text-white shadow-xl backdrop-blur-sm">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-sm font-semibold">Browse by Trajectory Length</div>
                  <button
                    type="button"
                    onClick={() => setShowTrajectoryLengths(false)}
                    className="rounded px-2 py-1 text-white/60 hover:bg-white/10 hover:text-white"
                    aria-label="Close trajectory lengths"
                  >
                    ×
                  </button>
                </div>
                <select
                  value={trajectoryLengthOrdering}
                  onChange={event => setTrajectoryLengthOrdering(event.target.value as TrajectoryLengthOrdering)}
                  className="mb-2 rounded-lg border border-white/15 bg-slate-900 px-2 py-1.5 text-xs text-white"
                >
                  <option value="length_desc">Longest to Shortest</option>
                  <option value="length_asc">Shortest to Longest</option>
                </select>
                {trajectoryLengthsQuery.isLoading ? (
                  <div className="py-4 text-center text-xs text-white/60">Loading trajectories…</div>
                ) : trajectoryLengthsQuery.isError ? (
                  <div className="py-4 text-center text-xs text-red-300">
                    {trajectoryLengthsQuery.error instanceof Error
                      ? trajectoryLengthsQuery.error.message
                      : "Could not load trajectories"}
                  </div>
                ) : trajectoryLengthsQuery.data?.trajectories.length ? (
                  <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
                    {trajectoryLengthsQuery.data.trajectories.map((trajectory, index) => (
                      <button
                        key={trajectory.object_id}
                        type="button"
                        onClick={() => {
                          const bulk = useBulkLinkStore.getState();
                          if (bulk.active && bulk.projectId === Number(projectId)) {
                            void bulk.select(Number(projectId), trajectory.object_id, trajectory.first_frame);
                            return;
                          }
                          setSelectedObjects([{
                            object_id: trajectory.object_id,
                            frame_id: trajectory.first_frame,
                            start_frame: trajectory.first_frame,
                            end_frame: trajectory.last_frame,
                          }]);
                          handleFrameJump(trajectory.first_frame);
                          safeToast({
                            title: `Object ${trajectory.object_id} selected`,
                            description: `${trajectory.length} frames · ${trajectory.first_frame}–${trajectory.last_frame}`,
                            duration: 1600,
                          });
                        }}
                        className="grid w-full grid-cols-[2rem_1fr_auto] items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-white/85 hover:bg-white/15"
                      >
                        <span className="text-white/45">{String(index + 1).padStart(2, "0")}</span>
                        <span>ID {trajectory.object_id}</span>
                        <span>{trajectory.length} frames</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="py-4 text-center text-xs text-white/60">No trajectories found.</div>
                )}
              </div>
            )}
            
            <div className="pointer-events-none absolute inset-y-3 right-3 z-50 flex flex-col items-end">
              <Button
                data-system-guide="workspace-menu-trigger"
                variant="ghost"
                size="sm"
                onClick={() => setIsToolbarOpen(!isToolbarOpen)}
                className="pointer-events-auto h-10 w-10 flex-shrink-0 rounded-xl bg-white/90 backdrop-blur-md border border-slate-200 shadow-xl hover:bg-white/100 text-xl font-bold"
              >
                ☰
              </Button>

              {isToolbarOpen && (
                <div
                  data-system-guide-scroll-container
                  className="pointer-events-auto mt-2 flex max-h-[calc(100%-3rem)] w-64 flex-col gap-1 overflow-y-auto overscroll-contain rounded-2xl border border-slate-200/80 bg-white/95 p-2 shadow-2xl backdrop-blur-lg animate-in slide-in-from-top-2 duration-200"
                >
                  <button
                    data-system-guide="menu-auto-pan"
                    onClick={() => {
                      setAutoPanEnabled(!autoPanEnabled);
                      safeToast({ title: `Auto-pan ${!autoPanEnabled ? "enabled" : "disabled"}`, duration: 1000 });
                    }}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all duration-200 ${
                      autoPanEnabled 
                        ? "bg-indigo-50 text-indigo-700 hover:bg-indigo-100" 
                        : "hover:bg-slate-100 text-slate-700"
                    }`}
                  >
                    <Target className="w-4 h-4" />
                    <span>Auto-pan {autoPanEnabled ? "ON" : "OFF"}</span>
                  </button>

                  <button
                    data-system-guide="menu-colors"
                    onClick={() => {
                      const nextTheme = videoColorTheme === "light" ? "dark" : "light";
                      setVideoColorTheme(nextTheme);
                      safeToast({
                        title: `${nextTheme === "light" ? "Light" : "Dark"} video color palette`,
                        duration: 1000,
                      });
                    }}
                    className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-slate-700 transition-all duration-200 hover:bg-slate-100"
                    title="Switch annotation colors for the video background"
                  >
                    <Palette className="h-4 w-4" />
                    <span>{videoColorTheme === "light" ? "Light video colors" : "Dark video colors"}</span>
                  </button>

                  <button
                    data-system-guide="menu-suggestions"
                    onClick={() => {
                      setShowSuggestions(prev => {
                        const newState = !prev;
                        safeToast({ title: `Suggestions ${newState ? "ON" : "OFF"}`, duration: 1000 });
                        return newState;
                      });
                    }}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-200 ${
                      showSuggestions
                        ? "bg-sky-50 text-sky-700 hover:bg-sky-100"
                        : "text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    <Lightbulb className="h-4 w-4" />
                    <span>Suggestions {showSuggestions ? "ON" : "OFF"}</span>
                  </button>

                  <button
                    data-system-guide="menu-skeleton"
                    onClick={() => {
                      setShowSkeleton(!showSkeleton);
                      safeToast({ title: `Skeleton ${!showSkeleton ? "ON" : "OFF"}`, duration: 1000 });
                    }}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all duration-200 ${
                      showSkeleton 
                        ? "bg-purple-50 text-purple-700 hover:bg-purple-100" 
                        : "hover:bg-slate-100 text-slate-700"
                    }`}
                  >
                    <span className="text-lg">🦴</span>
                    <span>Skeleton {showSkeleton ? "ON" : "OFF"}</span>
                  </button>

                  <button
                    data-system-guide="control-track"
                    onClick={() => setShowTrajectory(!showTrajectory)}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-200 ${
                      showTrajectory
                        ? "bg-teal-50 text-teal-700 hover:bg-teal-100"
                        : "text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    <span className="text-lg">〰</span>
                    <span>Track {showTrajectory ? "ON" : "OFF"}</span>
                  </button>

                  <button
                    data-system-guide="menu-confusion"
                    disabled={!projectId || recalculateMutation.isPending || isConfusionRunning}
                    onClick={() => recalculateMutation.mutate()}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-200 ${
                      isConfusionRunning
                        ? "bg-sky-50 text-sky-700 hover:bg-sky-100"
                        : "text-slate-700 hover:bg-slate-100"
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    <RefreshCw className={`h-4 w-4 ${isConfusionRunning ? "animate-spin" : ""}`} />
                    <span>
                      {isConfusionRunning
                        ? "Calculating..."
                        : recalculateMutation.isPending
                        ? "Starting..."
                        : "Confusion"}
                    </span>
                  </button>

                  <button
                    data-system-guide="menu-auto-interpolation"
                    onClick={() => {
                      setAutoInterpolation(!autoInterpolation);
                      safeToast({ title: `Auto-interpolation ${!autoInterpolation ? "enabled" : "disabled"}`, duration: 1000 });
                    }}
                    className={`flex items-center gap-3 px-3 py-3.5 rounded-xl text-sm font-medium transition-all duration-200 ${
                      autoInterpolation 
                        ? "bg-amber-50 text-amber-700 hover:bg-amber-100" 
                        : "hover:bg-slate-100 text-slate-700"
                    }`}
                  >
                    <span className="text-lg">⟳</span>
                    <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                      <span className="text-left leading-tight">Interpolate when<br />Linking</span>
                      <span className={`flex-shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold leading-none ${autoInterpolation ? "bg-emerald-100 text-emerald-700" : "bg-slate-200 text-slate-600"}`}>
                        {autoInterpolation ? "ON" : "OFF"}
                      </span>
                    </span>
                  </button>

                  <button
                    data-system-guide="menu-fill-selected-gaps"
                    onClick={fillSelectedTrajectoryGaps}
                    disabled={!projectId || selectedObjects.length !== 1 || isFillingTrajectoryGaps || isFillingAllTrajectoriesGaps}
                    className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-slate-700 transition-all duration-200 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isFillingTrajectoryGaps ? (
                      <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                    ) : (
                      <span className="text-lg">↗</span>
                    )}
                    <span className="flex-1 text-left">{isFillingTrajectoryGaps ? "Filling trajectory gaps..." : "Fill gaps for current trajectory"}</span>
                  </button>

                  <button
                    data-system-guide="menu-fill-all-gaps"
                    onClick={fillAllTrajectoriesGaps}
                    disabled={!projectId || isFillingTrajectoryGaps || isFillingAllTrajectoriesGaps}
                    className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-slate-700 transition-all duration-200 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isFillingAllTrajectoriesGaps ? (
                      <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                    ) : (
                      <span className="text-lg">⇶</span>
                    )}
                    <span className="flex-1 text-left">
                      {isFillingAllTrajectoriesGaps ? "Filling all trajectory gaps..." : "Fill gaps for all trajectories"}
                    </span>
                  </button>

                  <div className="border-t border-slate-200 my-1" />

                  <div data-system-guide="menu-trajectory-length" className="flex items-center gap-2 px-3 py-1">
                    <span className="text-xs text-slate-600">Trajectory (frames):</span>
                    <input
                      type="number"
                      min="1"
                      max="5000"
                      step="1"
                      aria-label="Trajectory frames"
                      value={trajectoryFramesInput}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => setTrajectoryFramesInput(event.target.value)}
                      onBlur={(event) => {
                        const rawValue = event.currentTarget.value.trim();
                        const parsedValue = Number(rawValue);
                        const nextFrames = rawValue !== "" && Number.isFinite(parsedValue)
                          ? Math.min(5000, Math.max(1, Math.trunc(parsedValue)))
                          : trajectoryFrames;
                        setTrajectoryFrames(nextFrames);
                        setTrajectoryFramesInput(String(nextFrames));
                      }}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") {
                          event.preventDefault();
                          event.currentTarget.blur();
                        }
                      }}
                      className="w-16 h-7 bg-white border border-slate-300 rounded text-xs px-2"
                    />
                  </div>
                  <div data-system-guide="menu-label-offset" className="flex items-center gap-2 px-3 py-1">
                    <span className="text-xs text-slate-600">Label offset:</span>
                    <input
                      type="range"
                      min="0.5"
                      max="2.0"
                      step="0.1"
                      value={labelOffsetScale}
                      onChange={(e) => setLabelOffsetScale(Number(e.target.value))}
                      className="w-24"
                    />
                    <span className="text-xs text-slate-500 w-8">{labelOffsetScale.toFixed(1)}</span>
                  </div>
                  <div data-system-guide="menu-text-size" className="flex items-center gap-2 px-3 py-1">
                    <span className="text-xs text-slate-600">Text size:</span>
                    <input
                      type="range"
                      min="0.5"
                      max="2.0"
                      step="0.1"
                      value={textSizeScale}
                      onChange={(e) => setTextSizeScale(Number(e.target.value))}
                      className="w-24"
                    />
                    <span className="text-xs text-slate-500 w-8">{textSizeScale.toFixed(1)}</span>
                  </div>
                  <div className="border-t border-slate-200 my-1" />

                  {downloadUrl ? (
                    <button
                      data-system-guide="menu-export"
                      onClick={() => {
                        const link = document.createElement("a");
                        link.href = downloadUrl;
                        link.download = `project_${projectId}_v${trkVersion}.trk`;
                        link.click();
                        setDownloadUrl(null);
                      }}
                      className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium bg-green-50 text-green-700 hover:bg-green-100 transition-all"
                    >
                      <span>⬇</span>
                      <span>Download TRK</span>
                    </button>
                  ) : (
                    <button
                      data-system-guide="menu-export"
                      onClick={() => exportMutation.mutate()}
                      disabled={!projectId}
                      className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition-all disabled:opacity-50"
                    >
                      <span>↗</span>
                      <span>Export TRK</span>
                    </button>
                  )}

                  <div className="border-t border-slate-200 my-1" />

                  {/* Refresh button */}
                  <button
                    data-system-guide="menu-refresh"
                    onClick={handleRefresh}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium bg-blue-50 text-blue-700 hover:bg-blue-100 transition-all"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Refresh Data (Ctrl+R)</span>
                  </button>

                  <button
                    data-system-guide="menu-unique-ids"
                    onClick={openUniqueIdsPopup}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-100 transition-all text-slate-700"
                  >
                    <span className="font-bold">i</span>
                    <span>Unique IDs</span>
                  </button>

                  <button
                    data-system-guide="menu-trajectory-lengths"
                    onClick={() => {
                      setShowTrajectoryLengths(true);
                      setIsToolbarOpen(false);
                    }}
                    className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-slate-700 transition-all hover:bg-slate-100"
                  >
                    <span>↕</span>
                    <span>Browse by Length</span>
                  </button>

                  <button
                    data-system-guide="menu-object-selection"
                    onClick={() => setShowObjectSelection(!showObjectSelection)}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-100 transition-all text-slate-700"
                  >
                    <span>📋</span>
                    <span>Object Selection</span>
                  </button>

                  <button
                    data-system-guide="menu-shortcut-numbers"
                    onClick={toggleShortcutNumbers}
                    aria-pressed={showShortcutNumbers}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-100 transition-all text-slate-700"
                  >
                    <span className="flex items-center gap-3">
                      <span>#</span>
                      <span>Shortcut Numbers (H)</span>
                    </span>
                    <span className={`text-xs font-semibold ${showShortcutNumbers ? "text-emerald-600" : "text-slate-400"}`}>
                      {showShortcutNumbers ? "On" : "Off"}
                    </span>
                  </button>

                  <button
                    data-system-guide="menu-shortcuts"
                    onClick={() => setShowShortcutModal(true)}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-100 transition-all text-slate-700"
                  >
                    <span>⌨</span>
                    <span>Shortcuts</span>
                  </button>

                  <button
                    data-system-guide="menu-confusion"
                    onClick={openConfusionPopup}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-100 transition-all text-slate-700"
                  >
                    <span>🔀</span>
                    <span>Confusion</span>
                  </button>

                  <Link
                    href="/ai-settings"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-100 transition-all text-slate-700"
                  >
                    <KeyRound className="h-4 w-4" />
                    <span>Connect Claude</span>
                  </Link>
                </div>
              )}
            </div>
            
            <div className="absolute top-2 left-1 text-white px-2 py-1 rounded text-xs">
              Frame: {currentFrame}
            </div>
          </div>
          
          <Separator className="my-1" />
          
          {/* Controls row – fixed height, no shrink */}
          <div data-system-guide="video-controls" className="flex items-center gap-2 flex-wrap flex-shrink-0 py-1">
            <Button 
              data-system-guide="control-undo"
              size="icon" 
              variant="ghost" 
              onClick={() => undoMutation.mutate()} 
              disabled={!canUndo || !projectId || isUndoRedoLoading}
            >
              <Undo className="w-4 h-4" />
            </Button>
            <Button 
              data-system-guide="control-redo"
              size="icon" 
              variant="ghost" 
              onClick={() => redoMutation.mutate()} 
              disabled={!canRedo || !projectId || isUndoRedoLoading}
            >
              <Redo className="w-4 h-4" />
            </Button>
            <Button data-system-guide="control-previous-frame" size="icon" variant="ghost" onClick={() => handleFrameStep(-1)}>
              <SkipBack />
            </Button>
            <Button data-system-guide="control-play" size="icon" variant="ghost" onClick={togglePlayPause} disabled={!video}>
              {isPlaying ? <Pause /> : <Play />}
            </Button>
            <Button data-system-guide="control-next-frame" size="icon" variant="ghost" onClick={() => handleFrameStep(1)}>
              <SkipForward />
            </Button>
            <Slider 
              data-system-guide="control-seek"
              value={[dragTime ?? currentTime]} 
              max={duration || 100} 
              step={0.01} 
              onValueChange={handleSliderChange} 
              onValueCommit={(val) => { handleSeek(val[0]); setDragTime(null); }} 
              className="flex-1 min-w-[240px]" 
            />
            <span className="text-[11px] text-[#5A5A5A] px-2 whitespace-nowrap tabular-nums">
              {formatTime(dragTime ?? currentTime)} / {formatTime(duration)}
            </span>
            <Button data-system-guide="control-zoom-out" size="icon" variant="ghost" onClick={handleZoomOut}>
              <ZoomOut className="w-3 h-3" />
            </Button>
            <Button data-system-guide="control-zoom-reset" size="sm" variant="ghost" onClick={handleResetZoom} className="px-2 text-xs font-semibold">
              Reset
            </Button>
            <Button data-system-guide="control-zoom-in" size="icon" variant="ghost" onClick={handleZoomIn}>
              <ZoomIn className="w-3 h-3" />
            </Button>
            {/* Speed popup */}
            <div className="relative">
              <button data-system-guide="control-speed" className="flex items-center gap-1 text-xs px-2 py-1 rounded" onClick={() => setShowSpeed(v=>!v)}>
                <Clock className="w-4 h-4" />
                <span>{playbackRate.toFixed(2).replace(/\.00$/,"")}x</span>
                <ChevronRight className={`w-3 h-3 transition-transform ${showSpeed?"rotate-90":""}`} />
              </button>
              {showSpeed && (
                <div
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Escape') setShowSpeed(false);
                  }}
                  className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 bg-[#212121] border border-[#3a3a3a] rounded-xl px-5 py-4 shadow-2xl z-50"
                  style={{ width: '380px', maxWidth: 'calc(100vw - 2rem)' }}
                >
                  <div className="flex justify-between items-start gap-2 mb-1">
                    <span className="text-white text-xs font-medium">Playback speed</span>
                    <div className="ml-auto text-right">
                      <div className="text-white text-xs font-bold">{playbackRate.toFixed(2).replace(/\.00$/, '')}x</div>
                      <div className="text-blue-300 text-[10px]">{formatFps(fps * playbackRate)} FPS</div>
                    </div>
                    <button type="button" aria-label="Close playback speed" onClick={() => setShowSpeed(false)} className="flex h-6 w-6 items-center justify-center rounded text-lg text-gray-300 hover:bg-white/10 hover:text-white">×</button>
                  </div>
                  <div className="mb-3 text-[10px] text-gray-400">Source: {formatFps(fps)} FPS</div>
                  <div className="flex items-start gap-4">
                    <button type="button" aria-label="Decrease playback speed" disabled={playbackRate <= MIN_PLAYBACK_RATE} onClick={() => setPlaybackRate(rate => Math.max(MIN_PLAYBACK_RATE, Number((rate - 0.1).toFixed(2))))} className="mt-1 h-8 w-8 shrink-0 rounded bg-[#3a3a3a] text-lg text-white disabled:opacity-40">−</button>
                  <div className="relative mt-[9px] min-w-0 flex-1 h-10 flex items-start pt-2">
                    <div className="absolute left-0 right-0 top-2 h-1.5 bg-[#3a3a3a] rounded-full" />
                    <div
                      className="absolute left-0 top-2 h-1.5 bg-blue-500 rounded-full"
                      style={{
                        width: `${playbackRateToSliderPosition(playbackRate)}%`,
                      }}
                    />
                    <input
                      type="range"
                      aria-label="Playback speed"
                      aria-valuetext={`${playbackRate} times`}
                      min="0"
                      max="100"
                      step="0.1"
                      value={playbackRateToSliderPosition(playbackRate)}
                      onChange={(e) => setPlaybackRate(sliderPositionToPlaybackRate(parseFloat(e.target.value)))}
                      className="playback-speed-range absolute -left-2.5 top-0 h-[22px] w-[calc(100%+1.25rem)] appearance-none bg-transparent cursor-pointer"
                      style={{ margin: 0, padding: 0 }}
                    />
                    <div
                      className="absolute w-5 h-5 bg-blue-500 rounded-full border-2 border-white pointer-events-none"
                      style={{
                        left: `${playbackRateToSliderPosition(playbackRate)}%`,
                        transform: 'translateX(-50%)',
                        top: '11px',
                        marginTop: '-10px',
                      }}
                    />
                    <div className="absolute left-0 right-0 top-2 pointer-events-none">
                      {PLAYBACK_RATE_PRESETS.map((speed, index, speeds) => (
                        <div
                          key={speed}
                          className="absolute top-0"
                          style={{
                            left: `${playbackRateToSliderPosition(speed)}%`,
                          }}
                        >
                          <span className="block h-2 w-px bg-gray-500" />
                          <button
                            type="button"
                            aria-label={`Set playback speed to ${speed} times`}
                            onClick={() => setPlaybackRate(speed)}
                            className="pointer-events-auto absolute top-2 whitespace-nowrap text-[9px] text-gray-400 hover:text-white"
                            style={{
                              transform: index === 0
                                ? 'translateX(0)'
                                : index === speeds.length - 1
                                  ? 'translateX(-100%)'
                                  : 'translateX(-50%)',
                            }}
                          >
                            {speed}x
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                    <button type="button" aria-label="Increase playback speed" disabled={playbackRate >= MAX_PLAYBACK_RATE} onClick={() => setPlaybackRate(rate => Math.min(MAX_PLAYBACK_RATE, Number((rate + 0.1).toFixed(2))))} className="mt-1 h-8 w-8 shrink-0 rounded bg-[#3a3a3a] text-lg text-white disabled:opacity-40">+</button>
                  </div>

                  <div className="grid grid-cols-4 mt-4 gap-2">
                    {PLAYBACK_RATE_PRESETS.map((speed) => {
                      const isActive = playbackRate === speed;
                      return (
                        <button
                          key={speed}
                          onClick={() => setPlaybackRate(speed)}
                          className={`min-w-0 py-1.5 text-xs font-medium rounded-md transition-colors ${
                            isActive
                              ? 'bg-blue-600 text-white'
                              : 'bg-[#3a3a3a] text-gray-300 hover:bg-[#4a4a4a]'
                          }`}
                        >
                          {speed}x
                        </button>
                      );
                    })}
                  </div>
                  <div className="text-center text-[10px] text-gray-500 mt-1">Normal</div>
                </div>
              )}
            </div>

            {/* Frame input */}
            <div data-system-guide="control-frame-jump" className="flex items-center gap-1 ml-1">
              <span className="text-[11px] text-[#5A5A5A] whitespace-nowrap">Frame</span>
              <Input 
                type="number" 
                placeholder="0" 
                min="0" 
                max={video?.duration ? Math.floor(video.duration * stableFpsRef.current) : undefined} 
                className="w-20 h-8 text-xs px-2" 
                value={frameInput} 
                onChange={(e) => setFrameInput(e.target.value)} 
                onKeyDown={(e) => { 
                  if(e.key==="Enter"){ 
                    const f=parseInt(e.currentTarget.value,10); 
                    if(!isNaN(f)) handleFrameJump(f); 
                  } 
                }} 
              />
              <Button size="icon" variant="ghost" onClick={() => { const f=parseInt(frameInput,10); if(!isNaN(f)) handleFrameJump(f); }} className="h-8 w-8">
                <SkipForward className="w-3 h-3" />
              </Button>
            </div>
          </div>

          <div
            role="separator"
            aria-label="Resize video and timeline. Double-click to reset."
            aria-orientation="horizontal"
            aria-valuemin={MIN_TIMELINE_HEIGHT}
            aria-valuenow={Math.round(timelineHeight)}
            tabIndex={0}
            title="Drag to resize · Double-click to reset"
            onPointerDown={handleTimelineResizeStart}
            onPointerMove={handleTimelineResizeMove}
            onPointerUp={handleTimelineResizeEnd}
            onPointerCancel={handleTimelineResizeEnd}
            onDoubleClick={resetTimelineHeight}
            className="group relative h-2 w-full shrink-0 touch-none cursor-row-resize bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <div className="absolute left-1/2 top-1/2 h-1 w-16 -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-300 transition-colors group-hover:bg-slate-500" />
          </div>

          {/* Unified timeline */}
          <div
            data-system-guide="trajectory-timeline"
            className="flex w-full flex-shrink-0 flex-col overflow-hidden rounded-md bg-gray-900"
            style={{ height: `${timelineHeight}px` }}
          >
            <div className="flex justify-between items-center mb-1 flex-wrap gap-2 flex-shrink-0 px-2 py-1">
              <span className="text-xs text-gray-300">
                Object Timelines
              </span>
              <div className="flex items-center gap-2">
                <select
                  value={coordinateMode}
                  onChange={(e) => setCoordinateMode(e.target.value as "x" | "y" | "skeleton-x" | "skeleton-y" | "all-speed")}
                  className="bg-gray-800 text-white text-xs rounded-md px-2 py-1 border border-gray-600"
                  disabled={timelineObjects.length === 0}
                >
                  <option value="x">Mean X</option>
                  <option value="y">Mean Y</option>
                  <option value="skeleton-x">All X</option>
                  <option value="skeleton-y">All Y</option>
                  <option value="all-speed">All Speed</option>
                </select>
                <div className="flex items-center gap-1">
                  <span className="text-xs text-gray-400">Visible frames:</span>
                  <input
                    type="number"
                    min="10"
                    max={getTotalFrames()}
                    step="10"
                    value={totalVisibleInput}
                    onChange={(e) => setTotalVisibleInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        let newVal = parseInt(totalVisibleInput, 10);
                        const total = getTotalFrames();
                        if (isNaN(newVal) || newVal < 10) newVal = 500;
                        newVal = Math.min(Math.max(newVal, 10), total);
                        setHalfWindow(Math.floor(newVal / 2));
                        setTotalVisibleInput(newVal.toString());
                      }
                    }}
                    className="w-20 h-7 bg-gray-800 text-white text-xs rounded-md px-2 border border-gray-600"
                  />
                  <button
                    onClick={() => {
                      let newVal = parseInt(totalVisibleInput, 10);
                      const total = getTotalFrames();
                      if (isNaN(newVal) || newVal < 10) newVal = 500;
                      newVal = Math.min(Math.max(newVal, 10), total);
                      setHalfWindow(Math.floor(newVal / 2));
                      setTotalVisibleInput(newVal.toString());
                    }}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs px-2 py-1 rounded-md"
                  >
                    Apply
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-col flex-1 min-h-0 gap-0 w-full overflow-x-hidden overflow-y-auto" ref={attachTimelineContainer}>
              {/* Trajectory chart */}
              <div className="flex-1 min-h-[100px] relative w-full">
                <div className="w-full h-full cursor-grab active:cursor-grabbing">
                  {/* FIX: removed minWidth so both charts share exact pixel width */}
                  <div style={{ width: '100%', height: '100%' }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={timelineObjects.length === 0
                          ? [{ frame: currentFrame }]
                          : isSkeletonCoordinateMode
                            ? (skeletonChartData.length > 0 ? skeletonChartData : [{ frame: currentFrame }])
                            : (chartData.length > 0 ? chartData : [{ frame: currentFrame }])}
                        margin={{ top: 5, right: 30, bottom: 5, left: 30 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#444" />
                        {hasVisibleTrajectoryGap && (
                          <ReferenceArea
                            x1={visibleGapStart!}
                            x2={visibleGapEnd!}
                            fill="#f59e0b"
                            fillOpacity={0.22}
                            stroke="#fbbf24"
                            strokeOpacity={0.9}
                            label={{
                              value: `${activeTrajectoryGap!.gap} frame gap`,
                              position: "insideTop",
                              fill: "#fde68a",
                              fontSize: 10,
                            }}
                          />
                        )}
                        {hasVisibleClipRange && (
                          <ReferenceArea
                            x1={visibleClipStart!}
                            x2={visibleClipEnd!}
                            fill="#8b5cf6"
                            fillOpacity={0.18}
                            stroke="#a78bfa"
                            strokeOpacity={0.7}
                          />
                        )}
                        {/* FIX: solid center line */}
                        <ReferenceLine
                          x={currentFrame}
                          stroke="#ff3333"
                          strokeWidth={2}
                          zIndex={1000}
                        />
                        <XAxis
                          type="number"
                          dataKey="frame"
                          domain={[minFrame, maxFrame]}
                          ticks={getAdaptiveFrameTicks(minFrame, maxFrame, 10)}
                          allowDataOverflow={true}
                          scale="linear"
                          padding={{ left: 0, right: 0 }}
                          interval={0}
                          minTickGap={20}
                          tick={{ fill: '#ccc', fontSize: 10 }}
                          tickFormatter={(frame) => Math.round(frame).toString()}
                          label={{ value: 'Frame', position: 'insideBottom', offset: -5, fill: '#aaa', fontSize: 10 }}
                        />
                        <YAxis
                          width={30}
                          axisLine={false}
                          tickMargin={0}
                          tick={{ fill: '#ccc', fontSize: 8 }}
                          domain={[0, 'auto']}
                          label={{
                            value: coordinateMode === 'x' ? 'Mean X' : coordinateMode === 'y' ? 'Mean Y' : coordinateMode === 'skeleton-x' ? 'All X' : coordinateMode === 'skeleton-y' ? 'All Y' : coordinateMode === 'all-speed' ? 'Speed (px/frame)' : 'Coordinates',
                            angle: -90,
                            position: 'insideLeft',
                            fill: '#aaa',
                            fontSize: 10,
                          }}
                        />
                        {!isSkeletonCoordinateMode && timelineObjects.length > 0 && uniqueObjectIds.map((objectId) => {
                          const color = getObjectColor(objectId);
                          const lines = [];
                          if (coordinateMode === 'x' || coordinateMode === 'xy') {
                            lines.push(
                              <RechartsLine
                                key={`${objectId}-x`}
                                type="linear"
                                dataKey={`obj_${objectId}_x`}
                                stroke={color}
                                strokeWidth={1.5}
                                dot={false}
                                activeDot={{ r: 4, fill: color }}
                                isAnimationActive={false}
                              />
                            );
                          }
                          if (coordinateMode === 'y' || coordinateMode === 'xy') {
                            lines.push(
                              <RechartsLine
                                key={`${objectId}-y`}
                                type="linear"
                                dataKey={`obj_${objectId}_y`}
                                stroke={color}
                                strokeWidth={1.5}
                                strokeDasharray={coordinateMode === 'xy' ? '4 3' : undefined}
                                dot={false}
                                activeDot={{ r: 4, fill: color }}
                                isAnimationActive={false}
                              />
                            );
                          }
                          return lines;
                        })}
                        {isSkeletonCoordinateMode && timelineObjects.length > 0 && skeletonSeries.flatMap(({ objectId, pointIndex }) => {
                          const color = `hsl(${(objectId * 47 + pointIndex * 23) % 360} 75% 60%)`;
                          const lines = [];
                          if (coordinateMode === "skeleton-x" || coordinateMode === "skeleton-xy") {
                            lines.push(<RechartsLine
                              key={`${objectId}-${pointIndex}-skeleton-x`}
                              type="linear"
                              dataKey={`obj_${objectId}_point_${pointIndex}_x`}
                              name={`Object ${objectId} Point ${pointIndex + 1} X`}
                              stroke={color}
                              strokeWidth={1.5}
                              dot={false}
                              isAnimationActive={false}
                            />);
                          }
                          if (coordinateMode === "skeleton-y" || coordinateMode === "skeleton-xy") {
                            lines.push(<RechartsLine
                              key={`${objectId}-${pointIndex}-skeleton-y`}
                              type="linear"
                              dataKey={`obj_${objectId}_point_${pointIndex}_y`}
                              name={`Object ${objectId} Point ${pointIndex + 1} Y`}
                              stroke={color}
                              strokeWidth={1.5}
                              strokeDasharray="3 2"
                              dot={false}
                              isAnimationActive={false}
                            />);
                          }
                          if (coordinateMode === "all-speed") {
                            lines.push(<RechartsLine
                              key={`${objectId}-${pointIndex}-speed`}
                              type="linear"
                              dataKey={`obj_${objectId}_point_${pointIndex}_speed`}
                              name={`Object ${objectId} Point ${pointIndex + 1} Speed`}
                              stroke={color}
                              strokeWidth={1.5}
                              dot={false}
                              activeDot={{ r: 4, fill: color }}
                              isAnimationActive={false}
                              connectNulls={false}
                            />);
                          }
                          return lines;
                        })}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
                {isSkeletonTimelineLoading && isSkeletonCoordinateMode && skeletonTimelinePoints.length === 0 ? (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <span className="inline-flex items-center text-xs text-gray-300 bg-slate-900/80 px-3 py-1 rounded">
                      <Loader2 className="mr-2 h-3 w-3 animate-spin" /> Loading skeleton points…
                    </span>
                  </div>
                ) : timelineObjects.length === 0 || (isSkeletonCoordinateMode ? skeletonChartData.length === 0 : timelinePoints.length === 0) ? (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <span className="text-xs text-gray-400 bg-slate-900/80 px-3 py-1 rounded">
                      {timelineObjects.length === 0
                        ? 'Select an object to see its trajectory'
                        : 'No trajectory data for selected object(s)'}
                    </span>
                  </div>
                ) : null}

                {hoverFrame !== null && hoverPos && (
                  <div
                    className="absolute pointer-events-none bg-black/80 text-white text-xs px-2 py-1 rounded shadow-lg border border-white/20"
                    style={{
                      left: hoverPos.x - 10,
                      top: hoverPos.y < 32 ? hoverPos.y + 12 : hoverPos.y - 10,
                      transform: hoverPos.y < 32 ? 'translateX(-100%)' : 'translate(-100%, -100%)',
                      zIndex: 100,
                    }}
                  >
                    Frame: {hoverFrame}
                  </div>
                )}
              </div>

              {/* Object ranges timeline */}
              <div
                className="relative w-full min-h-0 shrink-0"
                style={{ flex: '0 0 25%', minHeight: '28px' }}
              >
                {isLoadingUnique && !uniqueIdsData ? (
                  <div className="h-full flex items-center justify-center text-xs text-gray-400 bg-slate-900 rounded-md w-full">
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    Loading object ranges…
                  </div>
                  ) : fullVideoRangeObjects.length > 0 ? (
                  <ObjectRangesTimeline
                    objects={fullVideoRangeObjects}
                    currentFrame={currentFrame}
                    onSeek={handleFrameJump}
                    getObjectColor={getObjectColor}
                    totalFrames={getTotalFrames()}
                    halfWindow={halfWindow}
                    onWindowChange={(newHalf) => {
                      setHalfWindow(newHalf);
                      setTotalVisibleInput((newHalf * 2).toString());
                    }}
                    windowInput={totalVisibleInput}
                    setWindowInput={setTotalVisibleInput}
                    showControls={false}
                    showXAxisLabels={false}
                    compact={true}
                    frameToX={frameToX}
                    minFrame={minFrame}
                    maxFrame={maxFrame}
                    plotWidth={plotWidth}
                    leftPadding={measuredPadding.left}
                    rightPadding={measuredPadding.right}
                  />
                ) : (
                  <div className="h-full flex items-center justify-center text-xs text-gray-400 bg-slate-900 rounded-md w-full">
                    No object ranges loaded
                  </div>
                )}
              </div>
            </div>
          </div>
        </Card>
      </div>
      {showShortcutModal && (
        <div className="fixed inset-0 z-50 flex justify-end items-center">
          <div 
            className="absolute inset-0 bg-black/50"
            onClick={() => setShowShortcutModal(false)}
          />
          <div role="dialog" aria-modal="true" aria-label="Keyboard Shortcuts" className="relative w-[400px] max-h-[80vh] mr-4 bg-white rounded-xl shadow-xl flex flex-col animate-slide-in">
            <div className="flex justify-between items-center p-3 border-b">
              <p className="font-semibold text-sm">Keyboard Shortcuts</p>
              <Button size="sm" onClick={() => setShowShortcutModal(false)}>Close</Button>
            </div>
            <div className="overflow-y-auto p-3 space-y-4">
              {shortcuts.map((group, i) => (
                <div key={i}>
                  <p className="text-xs font-semibold text-gray-500 mb-2">{group.category}</p>
                  <div className="space-y-1">
                    {group.items.map((item, j) => (
                      <div key={j} className="flex items-start justify-between gap-3 px-3 py-2 bg-gray-50 rounded">
                        <span className="text-sm">{item.action}</span>
                        <span className="shrink-0 max-w-[45%] text-xs font-mono bg-gray-200 px-2 py-1 rounded">{item.key}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      <BulkLinkOverlapDialog
        open={bulkOverlapDialog !== null}
        message={bulkOverlapDialog}
        onOpenChange={open => { if (!open) setBulkOverlapDialog(null); }}
      />
    </>
  );
}
