// Package time re-exports Go's time, except that Now (and Since/Until)
// follow the simulated block time like `gno test`: 1234567890 at start,
// +5s per testing.SkipHeights block.
package time

import (
	gotime "time"

	"gno.land/zgnoshim"
)

type (
	Time       = gotime.Time
	Duration   = gotime.Duration
	Month      = gotime.Month
	Weekday    = gotime.Weekday
	Location   = gotime.Location
	ParseError = gotime.ParseError
)

const (
	Layout      = gotime.Layout
	ANSIC       = gotime.ANSIC
	UnixDate    = gotime.UnixDate
	RubyDate    = gotime.RubyDate
	RFC822      = gotime.RFC822
	RFC822Z     = gotime.RFC822Z
	RFC850      = gotime.RFC850
	RFC1123     = gotime.RFC1123
	RFC1123Z    = gotime.RFC1123Z
	RFC3339     = gotime.RFC3339
	RFC3339Nano = gotime.RFC3339Nano
	Kitchen     = gotime.Kitchen
	Stamp       = gotime.Stamp
	StampMilli  = gotime.StampMilli
	StampMicro  = gotime.StampMicro
	StampNano   = gotime.StampNano
	DateTime    = gotime.DateTime
	DateOnly    = gotime.DateOnly
	TimeOnly    = gotime.TimeOnly
	Nanosecond  = gotime.Nanosecond
	Microsecond = gotime.Microsecond
	Millisecond = gotime.Millisecond
	Second      = gotime.Second
	Minute      = gotime.Minute
	Hour        = gotime.Hour
	January     = gotime.January
	February    = gotime.February
	March       = gotime.March
	April       = gotime.April
	May         = gotime.May
	June        = gotime.June
	July        = gotime.July
	August      = gotime.August
	September   = gotime.September
	October     = gotime.October
	November    = gotime.November
	December    = gotime.December
	Sunday      = gotime.Sunday
	Monday      = gotime.Monday
	Tuesday     = gotime.Tuesday
	Wednesday   = gotime.Wednesday
	Thursday    = gotime.Thursday
	Friday      = gotime.Friday
	Saturday    = gotime.Saturday
)

var (
	UTC   = gotime.UTC
	Local = gotime.UTC
)

var (
	Date            = gotime.Date
	Unix            = gotime.Unix
	UnixMilli       = gotime.UnixMilli
	UnixMicro       = gotime.UnixMicro
	Parse           = gotime.Parse
	ParseInLocation = gotime.ParseInLocation
	ParseDuration   = gotime.ParseDuration
	FixedZone       = gotime.FixedZone
	LoadLocation    = gotime.LoadLocation
)

// Now is the simulated block time.
func Now() Time { return gotime.Unix(gnoshim.Ctx.Time, 0).UTC() }

// Since is Now().Sub(t).
func Since(t Time) Duration { return Now().Sub(t) }

// Until is t.Sub(Now()).
func Until(t Time) Duration { return t.Sub(Now()) }
