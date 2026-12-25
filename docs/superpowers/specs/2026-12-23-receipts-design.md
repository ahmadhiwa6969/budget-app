# Receipt photos (Stage 4e)

**Goal:** take a photo of a receipt while adding a payment, or later, and find it again on the phone and on the web.

## Rulings
1. **Where:** a row `Receipt` on the Add and Edit form of an expense or income (splits too): `Take a photo` · `Choose a photo`. Up to 3 per payment,
   shown as small pictures; a tap opens one full screen, with `Remove`. On the web only choosing a file.
2. **A photo never stands in the way of the money.** The payment is saved first and always. A photo that can't be stored or uploaded is said so, and
   is tried again; it never undoes, blocks or repeats a payment.
   *Corrected:* on the form of a payment that is saved already, a photo is added at once, without `Save changes`. With Repeat, a photo goes with the
   first payment. When that one isn't entered now (a later day, or so long ago that the schedule leaves it out), the form says beforehand that the
   photo isn't kept. If Android closes the app while the camera is open, what was typed on the form is lost, and the photo with it: it is deleted at
   the next start and never offered to another payment.
3. **Size:** the longest side at most 1600 px, JPEG about 0.7, normally under 400 KB. Making the smaller picture also takes off the place and camera
   details (EXIF); the original is never uploaded and never kept by the app.
   *Corrected:* a picture that is still over 2 MB gets a lower quality, then a smaller size. Newer Androids write details of their own into the smaller
   file, so everything in it that isn't needed to draw the picture is taken off as well.
4. **Which photos exist** is a synced `budget_settings` row per photo, key `receipt:<uuid>`, value `{v: 1, transactionId, size, width, height,
   addedAt}`, the way favourites are stored: no change of the tables, and older versions ignore it. When the owner removes the photo or its payment,
   `removedAt` is written into the value before the row is deleted. A restore deletes rows as well, but without it: that is how the two are told apart.
5. **The picture itself** is in a **private** Supabase Storage bucket `receipts`, at `<budget id>/<photo id>.jpg`. Only members of the budget can read,
   add or delete, by the same rule as the tables. JPEG only, at most 2 MB. Never a public link; the app downloads with the signed-in session.
6. **Offline:** the smaller picture is kept in the app's private folder and uploaded when there is a connection, from a queue that survives a restart.
   The web keeps nothing: there the picture is uploaded before its row is written, and without a connection the photo isn't added.
   A photo that the server refuses (too large, not allowed) is kept, said so, and tried once a day or when asked for.
   One request about photos runs at a time, and its time limit ends the request itself, so that payments always have room to sync beside it.
   A photo that waits but has no row any more (a restore took it away) leaves the phone a day after the phone first saw that, and only right after
   a complete sync.
   After the upload it stays as a cache, up to 100 MB, the oldest seen go first; one that isn't uploaded yet is never deleted.
7. **Removing** deletes the row at once, and the picture on the server after it, with later tries. Deleting a payment does the same. Undo within its time
   gives the photos back, so the picture on the server is deleted only after that: one day after a phone first saw the removal, by that phone's own
   clock, and only right after a sync that got and sent everything. Only phones do this; what the web removes waits for one.
   *Corrected:* the app has no undo for a deleted payment, so only the removal of a single photo can be undone. A payment that is replaced by a
   transfer wasn't deleted: its photos move to the transfer, where **they can't be seen anywhere**, and go when that is deleted. A payment deleted by an older
   version of the app, or on another device that didn't know of the photo yet, leaves its photo rows and pictures behind: they are never uploaded,
   shown or deleted. The same when the photos of a payment can't be removed on the web: the payment is deleted all the same.
   The phone keeps its copy until the deletion on the server is certain. A photo that is given back before that goes up again from this copy.
8. **Signing out** deletes the pictures on the phone. When some aren't uploaded, it says how many before it goes on, along with the existing words
   for unsaved changes. When the pictures can't be deleted after three tries, the owner may go on without that: no other account sees or uploads
   them, since each file carries its budget. When they can't be counted it says that some may not be uploaded; that is never taken for none. The question when
   another account signs in names the photos too, and nothing is erased without an answer.
9. **Export and restore:** a backup holds the rows but not the pictures, and Export says so. After a restore a photo whose picture still exists shows
   again; one whose picture is gone shows `Photo not available`, and can be removed. A restore never deletes pictures. A picture that another phone
   hasn't uploaded yet can't be told from one that is gone, so the words must fit both. A backup restored into another budget gets new photo ids:
   its pictures belong to the old budget and aren't available there. A photo row that is damaged doesn't spoil a backup: it is left out and counted
   with the other settings that can't be restored.
10. **Permissions:** the camera is asked for at the first `Take a photo` only. Choosing uses the system's photo picker: no access to all photos.
    No microphone. The app's manifest takes out both the microphone and reading all files, which packages ask for by themselves. A refused camera leaves choosing available and says where to allow it.
11. Without an account (a budget only on this phone) photos stay on the phone, and the row says so.

## Not in this version
Reading the amount off a receipt; PDF files; photos on transfers, loans, schedules and favourites; pictures within the backup.

## Tasks
1. Data: the migration with the bucket and its rules, the domain, the queue and cache, removal, sign-out, restore.
2. Screens: the row, the viewer, the camera and picker, the words, Export.
