export function parentAlbumID(albumID: string) {
   const separatorIndex = albumID.lastIndexOf('/')
   return separatorIndex === -1 ? undefined : albumID.slice(0, separatorIndex)
}

export function ancestorAlbumIDs(albumID: string) {
   const parts = albumID.split('/')
   return parts.slice(0, -1).map((_, index) =>
      parts.slice(0, index + 1).join('/')
   )
}
