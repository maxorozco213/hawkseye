const monthYear = new Intl.DateTimeFormat('en-US', {
   month: 'short',
   year: 'numeric',
   timeZone: 'UTC',
})

export function formatAlbumDate(date?: string, endDate?: string) {
   if (!date) return ''
   const start = monthYear.format(new Date(date))
   const end = endDate ? monthYear.format(new Date(endDate)) : start
   return start === end ? start : `${start} – ${end}`
}
