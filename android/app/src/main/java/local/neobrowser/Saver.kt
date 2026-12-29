package local.neobrowser

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import javax.net.ssl.HttpsURLConnection

/** Saves files from Forge. Android's own downloader refuses self-made certificates. */
class Saver(private val context: Context, private val store: Store) {
    data class Saved(val uri: Uri, val mime: String, val folder: String)

    /** Call from a background thread. */
    fun save(url: String, disposition: String? = null, type: String? = null): Saved {
        if (url.startsWith("data:")) return saveData(url)
        if (!Policy.canOpenPage(url)) throw IOException("Only files from Forge Neo can be saved.")
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = 10_000
        connection.readTimeout = 60_000
        connection.instanceFollowRedirects = false
        CookieManager.getInstance().getCookie(url)?.let { connection.setRequestProperty("Cookie", it) }
        val host = Policy.hostOf(url).orEmpty()
        if (connection is HttpsURLConnection) {
            val trusted = store.trustedCertificate(host)
            if (trusted != null) {
                connection.sslSocketFactory = Certificates.only(trusted)
            } else if (Address.hostKind(host) == HostKind.LOOPBACK) {
                connection.sslSocketFactory = Certificates.acceptAny()
            }
            // The exact certificate was checked, so the name on it doesn't matter.
            if (trusted != null || Address.hostKind(host) == HostKind.LOOPBACK) connection.setHostnameVerifier { _, _ -> true }
        }
        try {
            if (connection.responseCode != 200) throw IOException("Forge Neo answered with ${connection.responseCode}.")
            val mime = connection.contentType?.substringBefore(';')?.trim()?.ifEmpty { null } ?: type ?: "application/octet-stream"
            val name = nameFor(url, connection.getHeaderField("Content-Disposition") ?: disposition, mime)
            return connection.inputStream.use { write(name, mime, it) }
        } finally {
            connection.disconnect()
        }
    }

    private fun saveData(url: String): Saved {
        val (head, body) = url.removePrefix("data:").split(',', limit = 2).also { if (it.size != 2) throw IOException("Unreadable file.") }
        val mime = head.substringBefore(';').ifEmpty { "text/plain" }
        val bytes = if (head.endsWith(";base64")) Base64.decode(body, Base64.DEFAULT) else URLDecoder.decode(body.replace("+", "%2B"), "UTF-8").toByteArray()
        val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "bin"
        return write("forge-${System.currentTimeMillis()}.$extension", mime, bytes.inputStream())
    }

    private fun nameFor(url: String, disposition: String?, mime: String): String {
        // Forge serves images as /file=C:\folder\00001-123.png
        val path = runCatching { URLDecoder.decode(url.substringBefore('?').substringAfter("://").substringAfter('/', ""), "UTF-8") }.getOrDefault("")
        val last = path.substringAfterLast('/').substringAfterLast('\\').substringAfterLast('=')
        val name = if (disposition == null && Regex(""".+\.\w{2,5}""").matches(last)) last else URLUtil.guessFileName(url, disposition, mime)
        return name.replace(Regex("""[\\/:*?"<>|\u0000-\u001f]"""), "_").takeLast(120)
    }

    private fun write(name: String, mime: String, input: InputStream): Saved {
        val (collection, folder) = when {
            mime.startsWith("image/") && mime != "image/svg+xml" -> MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_PICTURES
            mime.startsWith("video/") -> MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_MOVIES
            else -> MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_DOWNLOADS
        }
        val resolver = context.contentResolver
        val details = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/Neo Browser")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(collection, details) ?: throw IOException("Android refused to save the file.")
        try {
            resolver.openOutputStream(uri)?.use(input::copyTo) ?: throw IOException("Android refused to save the file.")
        } catch (e: IOException) {
            resolver.delete(uri, null, null)
            throw e
        }
        resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        return Saved(uri, mime, "$folder/Neo Browser")
    }
}
