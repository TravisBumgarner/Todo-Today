import { Box, Button, type SxProps, TextField, Typography } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import { useLiveQuery } from "dexie-react-hooks";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ADD_OPTIONS, bucketCheckIns, dateForOption, type TDateOption, todayKey } from "../checkIns";
import CheckInRow, { overdueInk } from "../components/CheckInRow";
import RichTextEditor from "../components/RichTextEditor";
import { queries } from "../database";
import { SPACING } from "../styles/consts";
import type { TDateISODate } from "../types";
import { htmlToPlainText } from "../utilities";
import Modal from "./Modal";

const DEFAULT_OPTION = ADD_OPTIONS[2];

/**
 * Things to look at again on a future day. Add one with how far off it is,
 * and it waits here — grouped by how soon it comes due — until that day, when
 * it turns up above today's list.
 */
const LaterModal = () => {
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  // Either one of the quick options is chosen, or the date was set by hand.
  const [optionId, setOptionId] = useState<string | null>(DEFAULT_OPTION.id);
  const [date, setDate] = useState<TDateISODate>(dateForOption(DEFAULT_OPTION));
  const titleRef = useRef<HTMLInputElement>(null);

  const today = todayKey();
  const checkIns = useLiveQuery(() => queries.getCheckIns());

  // The modal animates in, so focus on the next frame — focusing during the
  // first render loses out to MUI moving focus to the dialog root.
  useEffect(() => {
    const frame = requestAnimationFrame(() => titleRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const buckets = useMemo(() => bucketCheckIns(checkIns ?? [], today), [checkIns, today]);
  const overdueCount = useMemo(
    () => (checkIns ?? []).filter((checkIn) => checkIn.date < today).length,
    [checkIns, today]
  );

  const pickOption = useCallback((option: TDateOption) => {
    setOptionId(option.id);
    setDate(dateForOption(option));
  }, []);

  const pickDate = useCallback((value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    setOptionId(null);
    setDate(value as TDateISODate);
  }, []);

  const canAdd = title.trim() !== "";

  const add = useCallback(async () => {
    if (!title.trim()) return;
    // An editor that was typed in and emptied still holds a stray <br>.
    const hasNote = htmlToPlainText(note) !== "" || note.includes("rte-check");
    await queries.addCheckIn({ title: title.trim(), note: hasNote ? note : "", date });
    // Keep the chosen distance — adding a few in a row usually means the same
    // "in a couple of weeks".
    setTitle("");
    setNote("");
    titleRef.current?.focus();
  }, [title, note, date]);

  const addOnEnter = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      void add();
    },
    [add]
  );

  const total = checkIns?.length ?? 0;

  return (
    <Modal title="Later" showModal={true} styles={{ width: 700 }}>
      <Box sx={{ display: "flex", flexDirection: "column", gap: SPACING.SMALL.PX }}>
        <Box sx={addPanelSx}>
          <Box sx={{ display: "flex", alignItems: "center", gap: SPACING.SMALL.PX }}>
            <TextField
              fullWidth
              size="small"
              placeholder="What do you want to check on?"
              value={title}
              inputRef={titleRef}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={addOnEnter}
            />
            <Button variant="contained" disabled={!canAdd} onClick={add} sx={{ flexShrink: 0 }}>
              Add
            </Button>
          </Box>
          <RichTextEditor
            value={note}
            placeholder="Add notes — type [] for a checklist item"
            onChange={setNote}
          />
          {/* One line: how far off, then the exact day that works out to. */}
          <Box sx={whenRowSx}>
            <Typography variant="body2" sx={{ flexShrink: 0 }}>
              Check back in
            </Typography>
            {ADD_OPTIONS.map((option) => (
              <Button
                key={option.id}
                variant={option.id === optionId ? "contained" : "outlined"}
                onClick={() => pickOption(option)}
                sx={{ flexShrink: 0 }}
              >
                {option.label}
              </Button>
            ))}
            <TextField
              type="date"
              size="small"
              value={date}
              onChange={(event) => pickDate(event.target.value)}
              slotProps={{ htmlInput: { "aria-label": "Check back on" } }}
              sx={{ marginLeft: "auto", flexShrink: 0 }}
            />
          </Box>
        </Box>

        <Typography variant="body2" sx={{ minHeight: 18, paddingLeft: SPACING.TINY.PX }}>
          {checkIns === undefined
            ? "Loading…"
            : [
                `${total} ${total === 1 ? "check-in" : "check-ins"}`,
                overdueCount > 0 ? `${overdueCount} overdue` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
        </Typography>

        <Box sx={listSx}>
          {checkIns !== undefined && total === 0 && (
            <Typography variant="body2" sx={{ padding: SPACING.SMALL.PX }}>
              Nothing waiting. Add something you want to look at again later — it will show up above
              your list on the day.
            </Typography>
          )}
          {buckets.map((bucket) => (
            <Box key={bucket.key} sx={{ marginBottom: SPACING.SMALL.PX }}>
              <Typography sx={bucketLabelSx(bucket.overdue)}>{bucket.label}</Typography>
              {bucket.checkIns.map((checkIn) => (
                <CheckInRow
                  key={checkIn.id}
                  checkIn={checkIn}
                  today={today}
                  showWeekday={bucket.showWeekday}
                />
              ))}
            </Box>
          ))}
        </Box>
      </Box>
    </Modal>
  );
};

const addPanelSx: SxProps<Theme> = (theme) => ({
  display: "flex",
  flexDirection: "column",
  gap: SPACING.SMALL.PX,
  padding: SPACING.SMALL.PX,
  borderRadius: `${theme.shape.borderRadius}px`,
  bgcolor: theme.app.panel,
  border: `1px solid ${theme.palette.divider}`,
  "& .MuiOutlinedInput-root": { bgcolor: "background.default" },
});

const whenRowSx: SxProps = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: SPACING.TINY.PX,
};

const listSx: SxProps = {
  overflowY: "auto",
  // A fixed height rather than a max, so the modal doesn't resize under the
  // pointer as check-ins come and go. Scales with the window.
  height: "clamp(140px, calc(100vh - 350px), 520px)",
  flexShrink: 0,
};

export const bucketLabelSx =
  (overdue: boolean): SxProps<Theme> =>
  (theme) => ({
    fontSize: "12px",
    fontWeight: 700,
    textTransform: theme.app.labelTransform,
    letterSpacing: theme.app.labelSpacing,
    margin: `0 0 ${SPACING.TINY.PX} 2px`,
    color: overdue ? overdueInk(theme) : theme.palette.text.secondary,
  });

export default LaterModal;
