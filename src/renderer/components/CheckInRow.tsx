import { ChevronRight } from '@mui/icons-material'
import { Box, Button, IconButton, Popover, type SxProps, TextField, Typography } from '@mui/material'
import { darken, type Theme } from '@mui/material/styles'
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useMemo, useState } from 'react'

import {
  dateForOption,
  formatCheckInDate,
  relativeLabel,
  SNOOZE_OPTIONS,
  type TDateOption,
  todayKey,
} from '../checkIns'
import { queries } from '../database'
import { useDebouncedPersist } from '../hooks/useDebouncedPersist'
import { SPACING } from '../styles/consts'
import type { TCheckIn, TDateISODate } from '../types'
import { htmlToPlainText } from '../utilities'
import RichTextEditor from './RichTextEditor'
import Tooltip from './Tooltip'

interface Props {
  checkIn: TCheckIn
  today: TDateISODate
  /** Spell out the weekday — worth it only for dates a few days off. */
  showWeekday?: boolean
  /** What the "make this a task" button says where the row is shown. */
  doLabel?: string
}

/** Enter finishes a field rather than adding a line to it. */
const blurOnEnter = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== 'Enter') return
  event.preventDefault()
  ;(event.target as HTMLElement).blur()
}

/**
 * One check-in: when it comes due, what it is, and the three things you can do
 * about it. It edits the way a task does: the title in place, and the note in
 * the same rich text editor as a task's details, behind the same chevron.
 */
const CheckInRow = ({ checkIn, today, showWeekday = false, doLabel = 'Do today' }: Props) => {
  const [title, setTitle] = useState(checkIn.title)
  const [note, setNote] = useState(checkIn.note)
  // Like a task, a check-in that already has a note opens showing it.
  const [showNote, setShowNote] = useState(() => htmlToPlainText(checkIn.note) !== '')
  const [dateAnchor, setDateAnchor] = useState<HTMLElement | null>(null)

  // Follow changes made elsewhere (the same check-in shows in the Later view
  // and above today's list).
  useEffect(() => setTitle(checkIn.title), [checkIn.title])
  useEffect(() => setNote(checkIn.note), [checkIn.note])

  const overdue = checkIn.date < today

  const saveTitle = useCallback(() => {
    const next = title.trim()
    // A check-in with no title is nothing — put back what was there.
    if (!next) {
      setTitle(checkIn.title)
      return
    }
    if (next !== checkIn.title) void queries.updateCheckIn(checkIn.id, { title: next })
  }, [title, checkIn.id, checkIn.title])

  const persistNote = useDebouncedPersist<string>(
    useCallback(
      (html: string) => {
        void queries.updateCheckIn(checkIn.id, { note: html })
      },
      [checkIn.id],
    ),
  )

  const handleNoteChange = useCallback(
    (html: string) => {
      setNote(html)
      persistNote(html)
    },
    [persistNote],
  )

  const notePreview = useMemo(() => htmlToPlainText(note), [note])

  const openDate = useCallback((event: MouseEvent<HTMLElement>) => {
    setDateAnchor(event.currentTarget)
  }, [])

  const closeDate = useCallback(() => setDateAnchor(null), [])

  const pickOption = useCallback(
    (option: TDateOption) => {
      void queries.updateCheckIn(checkIn.id, { date: dateForOption(option) })
      setDateAnchor(null)
    },
    [checkIn.id],
  )

  const pickDate = useCallback(
    (value: string) => {
      // The native picker hands back "" while a date is half typed.
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
      void queries.updateCheckIn(checkIn.id, { date: value as TDateISODate })
    },
    [checkIn.id],
  )

  const doToday = useCallback(() => {
    void queries.convertCheckInToTask(checkIn.id, todayKey())
  }, [checkIn.id])

  const dismiss = useCallback(() => {
    void queries.deleteCheckIn(checkIn.id)
  }, [checkIn.id])

  return (
    <Box sx={rowSx(overdue)}>
      <Box sx={headerSx}>
        <Tooltip title="Change date">
          <Box component="button" type="button" onClick={openDate} sx={dateButtonSx}>
            <Box component="span" sx={dateSx(overdue)}>
              {formatCheckInDate(checkIn.date, showWeekday)}
            </Box>
            <Box component="span" sx={relativeSx(overdue)}>
              {relativeLabel(checkIn.date, today)}
            </Box>
          </Box>
        </Tooltip>

        <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
          <TextField
            fullWidth
            multiline
            size="small"
            placeholder="Check on…"
            value={title}
            onChange={(event) => setTitle(event.target.value.replace(/\s*\n\s*/g, ' '))}
            onBlur={saveTitle}
            onKeyDown={blurOnEnter}
            sx={titleFieldSx}
          />
          {!showNote && notePreview && (
            <Typography variant="body2" noWrap>
              {notePreview}
            </Typography>
          )}
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'center', gap: SPACING.TINY.PX, flexShrink: 0 }}>
          <Button variant={overdue || checkIn.date === today ? 'contained' : 'outlined'} onClick={doToday}>
            {doLabel}
          </Button>
          <Button variant="outlined" onClick={openDate}>
            Snooze
          </Button>
          <Button variant="outlined" onClick={dismiss}>
            Dismiss
          </Button>
          <IconButton size="small" onClick={() => setShowNote((prev) => !prev)}>
            <Tooltip title={showNote ? 'Hide note' : 'Show note'}>
              <ChevronRight
                color="info"
                fontSize="small"
                sx={{ transform: `rotate(${showNote ? '90deg' : '0deg'})` }}
              />
            </Tooltip>
          </IconButton>
        </Box>
      </Box>

      {showNote && (
        <Box sx={noteWrapperSx}>
          <RichTextEditor
            value={note}
            placeholder="Add notes — type [] for a checklist item"
            onChange={handleNoteChange}
          />
        </Box>
      )}

      <Popover
        open={dateAnchor !== null}
        anchorEl={dateAnchor}
        onClose={closeDate}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      >
        <Box sx={popoverSx}>
          <Typography variant="body2">Check back</Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: SPACING.TINY.PX }}>
            {SNOOZE_OPTIONS.map((option) => (
              <Button key={option.id} variant="outlined" onClick={() => pickOption(option)}>
                {option.label}
              </Button>
            ))}
          </Box>
          <TextField
            type="date"
            size="small"
            value={checkIn.date}
            onChange={(event) => pickDate(event.target.value)}
            slotProps={{ htmlInput: { 'aria-label': 'Check back on' } }}
          />
        </Box>
      </Popover>
    </Box>
  )
}

/** Ink for "this is late": the theme's warning color, darkened on light grounds so it stays readable as text. */
export const overdueInk = (theme: Theme) =>
  theme.palette.mode === 'dark' ? theme.palette.warning.main : darken(theme.palette.warning.main, 0.4)

const rowSx =
  (overdue: boolean): SxProps<Theme> =>
  (theme) => ({
    display: 'flex',
    flexDirection: 'column',
    padding: `${theme.app.density.rowPadY}px ${SPACING.SMALL.PX}`,
    marginBottom: `${theme.app.density.itemGap}px`,
    borderRadius: `${theme.shape.borderRadius}px`,
    bgcolor: 'background.paper',
    border: theme.app.border,
    borderColor: overdue ? theme.palette.warning.main : undefined,
    boxShadow: theme.app.cardShadow,
  })

const headerSx: SxProps = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: SPACING.SMALL.PX,
}

// Same divider a task puts between its title and its details.
const noteWrapperSx: SxProps<Theme> = (theme) => ({
  marginTop: SPACING.TINY.PX,
  paddingTop: SPACING.TINY.PX,
  borderTop: `1px dashed ${theme.palette.divider}`,
})

const dateButtonSx: SxProps<Theme> = (theme) => ({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '1px',
  width: 96,
  flexShrink: 0,
  padding: '2px 4px',
  border: 0,
  borderRadius: `${Math.min(theme.shape.borderRadius, 6)}px`,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  '&:hover': { backgroundColor: theme.app.surface2 },
})

const dateSx =
  (overdue: boolean): SxProps<Theme> =>
  (theme) => ({
    fontSize: '14px',
    fontWeight: 700,
    color: overdue ? overdueInk(theme) : theme.palette.text.primary,
  })

const relativeSx =
  (overdue: boolean): SxProps<Theme> =>
  (theme) => ({
    fontFamily: theme.app.fontMeta,
    fontSize: '11px',
    color: overdue ? overdueInk(theme) : theme.palette.text.secondary,
  })

// Borderless, like a task's title: it reads as text until you click into it.
const titleFieldSx: SxProps<Theme> = (theme) => ({
  display: 'block',
  '& .MuiOutlinedInput-root': {
    padding: 0,
    '&.MuiInputBase-multiline': { padding: 0 },
    '& fieldset': { border: 'none' },
    '& textarea': {
      padding: 0,
      overflowWrap: 'anywhere',
      fontSize: `${theme.app.density.titleSize}px`,
      fontWeight: 600,
      lineHeight: 1.3,
    },
  },
})

const popoverSx: SxProps = {
  display: 'flex',
  flexDirection: 'column',
  gap: SPACING.SMALL.PX,
  padding: SPACING.SMALL.PX,
  maxWidth: 300,
}

export default CheckInRow
