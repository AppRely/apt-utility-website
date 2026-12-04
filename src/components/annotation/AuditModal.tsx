"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog";
import { X, Download } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/Button";
import { useQuery } from "@tanstack/react-query";
import { getActivityLogs } from "@/lib/api/getActivityLogs";
import { exportActivityLogs } from "@/lib/api/exportActivityLogs";
import { getISTDateTimeParts } from "@/lib/utils/formatDateTime";
import { AuditModalProps, NormalizedObject } from "@/types";

const MAX_INLINE_BULK_ROWS = 10;

type AuditBulkObject = {
  object_id: number;
  start_frame?: number;
  end_frame?: number;
  gaps_filled?: number;
  frames_created?: number;
};

function formatInterpolateAllLabel(
  object: AuditBulkObject,
  objectsData: any
): string {
  const gaps =
    object.gaps_filled ??
    (objectsData?.total_trajectories_modified === 1
      ? objectsData?.total_gaps_filled
      : undefined);
  const frames =
    object.frames_created ??
    (objectsData?.total_trajectories_modified === 1
      ? objectsData?.total_frames_created
      : undefined);

  if (typeof gaps === "number" && typeof frames === "number") {
    const gapLabel = gaps === 1 ? "1 gap" : `${gaps} gaps`;
    const frameLabel = frames === 1 ? "1 frame" : `${frames} frames`;
    return `Fill all gaps (${gapLabel}, ${frameLabel})`;
  }
  return "Fill all gaps";
}

// Helper to normalize objects based on operation type
// Returns obj1, obj2, and optionally newObjectId (for break operations)
function normalizeObjects(
  operation: string,
  objectsData: any
): { obj1: NormalizedObject; obj2: NormalizedObject | null; newObjectId: number | null } {
  let obj1: NormalizedObject = {};
  let obj2: NormalizedObject | null = null;
  let newObjectId: number | null = null;

  switch (operation.toLowerCase()) {
    case "link":
    case "swap":
      obj1 = {
        id: objectsData.object_1_id,
        start_frame: objectsData.object_1_start,
        end_frame: objectsData.object_1_end,
      };
      obj2 = {
        id: objectsData.object_2_id,
        start_frame: objectsData.object_2_start,
        end_frame: objectsData.object_2_end,
      };
      break;

    case "delete":
      obj1 = {
        id: objectsData.object_id,
        start_frame: objectsData.object_start ?? objectsData.start_frame,
        end_frame: objectsData.object_end ?? objectsData.end_frame,
      };
      obj2 = null;
      break;

    case "clip":
      obj1 = {
        id: objectsData.old_object_id,
        start_frame: objectsData.clip_start_frame,
        end_frame: objectsData.clip_end_frame,
      };
      obj2 = null;
      newObjectId = objectsData.new_object_id;
      break;

    case "overlap":
      obj1 = {
        id: objectsData.winner_object,
        start_frame: objectsData.overlap_start,
        end_frame: objectsData.overlap_end,
      };
      obj2 = {
        id: objectsData.loser_object,
        start_frame: objectsData.overlap_start,
        end_frame: objectsData.overlap_end,
      };
      break;

    case "interpolate":
      obj1 = {
        id: objectsData.source_object_id,
        start_frame: undefined,
        end_frame: objectsData.source_end_frame,
      };
      obj2 = {
        id: objectsData.target_object_id,
        start_frame: objectsData.target_start_frame,
        end_frame: undefined,
      };
      break;

    case "break_object":
      obj1 = {
        id: objectsData.object_id,
        start_frame: objectsData.object_start ?? objectsData.start_frame,
        end_frame: objectsData.object_end ?? objectsData.end_frame,
      };
      obj2 = {
        id: objectsData.new_object_id,
        start_frame: objectsData.new_object_id_start,
        end_frame: objectsData.new_object_id_end,
      };
      newObjectId = objectsData.new_object_id;
      break;

    case "break_before":
    case "break_after":
      // Both have old_object and new_object fields
      obj1 = {
        id: objectsData.old_object_id,
        start_frame: objectsData.old_start_frame,
        end_frame: objectsData.old_end_frame,
      };
      obj2 = {
        id: objectsData.new_object_id,
        start_frame: objectsData.new_start_frame,
        end_frame: objectsData.new_end_frame,
      };
      newObjectId = objectsData.new_object_id;
      break;

    default:
      obj1 = {};
      obj2 = null;
      break;
  }

  return { obj1, obj2, newObjectId };
}

export default function AuditModal({
  open,
  onClose,
  projectId,
}: AuditModalProps) {
  const [isExporting, setIsExporting] = useState(false);
  const [expandedLogs, setExpandedLogs] = useState<Record<number, boolean>>({});

  const { data, isLoading, error } = useQuery({
    queryKey: ["activityLogs", projectId],
    queryFn: () => getActivityLogs(projectId),
    enabled: open && !!projectId,
  });

  const logs = data?.data?.logs ?? [];

  const renderDateTime = (value: unknown) => {
    const parts = getISTDateTimeParts(value);

    if (!parts) return "—";

    return (
      <div className="flex flex-col items-start leading-tight">
        <span className="text-gray-900">{parts.date}</span>
        <span className="mt-1 text-xs text-gray-500">{parts.time}</span>
      </div>
    );
  };

  const handleExport = async () => {
    if (!projectId) return;
    setIsExporting(true);
    try {
      await exportActivityLogs(projectId);
    } catch (err) {
      console.error("Export error:", err);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent
        data-system-guide="audit-dialog"
        className="max-w-5xl fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
        onInteractOutside={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-system-guide-ui]")) {
            event.preventDefault();
          }
        }}
      >
        <DialogClose asChild>
          <button className="absolute top-3 right-3 hover:bg-gray-100 p-1 rounded-full">
            <X className="w-5 h-5" />
          </button>
        </DialogClose>

        <DialogHeader className="flex flex-row items-center justify-between pr-8">
          <DialogTitle className="text-center text-xl font-semibold">
            Activity Logs
          </DialogTitle>
          <Button
            data-system-guide="audit-export"
            variant="outline"
            size="sm"
            onClick={handleExport}
            disabled={isExporting || logs.length === 0}
            className="flex items-center gap-2"
          >
            <Download className="h-4 w-4" />
            {isExporting ? "Exporting..." : "Export CSV"}
          </Button>
        </DialogHeader>

        <div data-system-guide="audit-table">
          {isLoading && <p className="text-center py-4">Loading...</p>}

          {error && (
            <p className="text-center text-red-500 py-4">Failed to load logs</p>
          )}

          {!isLoading && logs.length === 0 && (
            <p className="text-center py-4 text-gray-500">
              No activity logs found
            </p>
          )}

          {logs.length > 0 && (
            <div className="max-h-[400px] overflow-y-auto border rounded-md mt-3">
              <Table className="text-left">
                {/* Sticky header fix applied here */}
                <TableHeader className="sticky top-0 z-10 bg-[#3B3B3B] text-white hover:bg-[#3B3B3B]">
                <TableRow className="hover:bg-[#3B3B3B]">
                  <TableHead className="text-left text-white">
                    Sr. No.
                  </TableHead>
                  <TableHead className="text-left text-white">
                    Obj1 ID
                  </TableHead>
                  <TableHead className="text-left text-white">
                    Obj1 Start
                  </TableHead>
                  <TableHead className="text-left text-white">
                    Obj1 End
                  </TableHead>
                  <TableHead className="text-left text-white">
                    Obj2 ID
                  </TableHead>
                  <TableHead className="text-left text-white">
                    Obj2 Start
                  </TableHead>
                  <TableHead className="text-left text-white">
                    Obj2 End
                  </TableHead>
                  <TableHead className="text-left text-white">
                    New Obj ID
                  </TableHead>
                  <TableHead className="text-left text-white">
                    Operation
                  </TableHead>
                  <TableHead className="text-left text-white">
                    Updated At (IST)
                  </TableHead>
                </TableRow>
                </TableHeader>

                <TableBody>
                {[...logs]
                  .sort(
                    (a: any, b: any) =>
                      new Date(b.activity_updated_at).getTime() -
                      new Date(a.activity_updated_at).getTime()
                  )
                  .map((log: any, index: number) => {
                    const { obj1, obj2, newObjectId } = normalizeObjects(
                      log.operation,
                      log.objects_data
                    );

                    const operation = (log.operation ?? "").toLowerCase();
                    const isBulkDelete = operation === "bulk_delete";
                    const isBulkLink = operation === "bulk_link";
                    const isInterpolateAll =
                      operation === "interpolate_all" ||
                      (operation === "interpolate" &&
                        log.objects_data?.mode === "all_trajectories");

                    if (isBulkDelete || isBulkLink || isInterpolateAll) {
                      const allObjects: AuditBulkObject[] = log.objects_data?.objects?.length
                        ? log.objects_data.objects
                        : (log.objects_data?.object_ids ?? []).map(
                            (object_id: number) => ({ object_id })
                          );

                      if (allObjects.length === 0) {
                        return (
                          <TableRow key={log.activity_id}>
                            <TableCell className="text-left font-medium">
                              {index + 1}
                            </TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>
                              {isBulkLink
                                ? `Bulk link → ${log.objects_data?.master_object_id ?? "-"}`
                                : isBulkDelete
                                  ? "Bulk delete"
                                  : "Fill all gaps"}
                            </TableCell>
                            <TableCell>
                              {renderDateTime(log.activity_updated_at)}
                            </TableCell>
                          </TableRow>
                        );
                      }

                      const isExpanded = !!expandedLogs[log.activity_id];
                      const hasOverflow =
                        isInterpolateAll && allObjects.length > MAX_INLINE_BULK_ROWS;
                      const visibleObjects =
                        hasOverflow && !isExpanded
                          ? allObjects.slice(0, MAX_INLINE_BULK_ROWS)
                          : allObjects;

                      const rows = visibleObjects.map(
                        (object: AuditBulkObject, objectIndex: number) => (
                          <TableRow
                            key={`${log.activity_id}-${object.object_id}-${objectIndex}`}
                          >
                            <TableCell>
                              {objectIndex === 0 ? index + 1 : ""}
                            </TableCell>
                            <TableCell>
                              {object.object_id}
                              {isBulkLink &&
                                object.object_id ===
                                  log.objects_data?.master_object_id && (
                                  <span className="ml-1 text-xs font-medium text-teal-700">
                                    (master)
                                  </span>
                                )}
                            </TableCell>
                            <TableCell>{object.start_frame ?? "-"}</TableCell>
                            <TableCell>{object.end_frame ?? "-"}</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>-</TableCell>
                            <TableCell>
                              {isBulkLink
                                ? `Bulk link → ${log.objects_data?.master_object_id ?? "-"}`
                                : isBulkDelete
                                  ? "Bulk delete"
                                  : formatInterpolateAllLabel(
                                      object,
                                      log.objects_data
                                    )}
                            </TableCell>
                            <TableCell>
                              {renderDateTime(log.activity_updated_at)}
                            </TableCell>
                          </TableRow>
                        )
                      );

                      if (hasOverflow) {
                        rows.push(
                          <TableRow key={`${log.activity_id}-toggle`}>
                            <TableCell />
                            <TableCell colSpan={9} className="text-xs text-gray-600">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedLogs((prev) => ({
                                    ...prev,
                                    [log.activity_id]: !prev[log.activity_id],
                                  }))
                                }
                                className="font-medium text-blue-600 hover:underline"
                              >
                                {isExpanded
                                  ? `Show fewer trajectories (showing all ${allObjects.length})`
                                  : `Show all ${allObjects.length} modified trajectories (+${allObjects.length - MAX_INLINE_BULK_ROWS} more)`}
                              </button>
                            </TableCell>
                          </TableRow>
                        );
                      }

                      return rows;
                    }

                    return (
                      <TableRow key={log.activity_id}>
                        <TableCell className="text-left font-medium">
                          {index + 1}
                        </TableCell>

                        <TableCell className="text-left">
                          {obj1.id ?? "-"}
                        </TableCell>
                        <TableCell className="text-left">
                          {obj1.start_frame ?? "-"}
                        </TableCell>
                        <TableCell className="text-left">
                          {obj1.end_frame ?? "-"}
                        </TableCell>

                        <TableCell className="text-left">
                          {obj2?.id ?? "-"}
                        </TableCell>
                        <TableCell className="text-left">
                          {obj2?.start_frame ?? "-"}
                        </TableCell>
                        <TableCell className="text-left">
                          {obj2?.end_frame ?? "-"}
                        </TableCell>

                        <TableCell className="text-left">
                          {newObjectId ?? "-"}
                        </TableCell>

                        <TableCell className="text-left capitalize">
                          {log.operation.replace("_", " ")}
                        </TableCell>

                        <TableCell className="text-left">
                          {renderDateTime(log.activity_updated_at)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
