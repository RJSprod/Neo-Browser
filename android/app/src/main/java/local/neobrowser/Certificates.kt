package local.neobrowser

import android.annotation.SuppressLint
import android.util.Base64
import java.net.InetSocketAddress
import java.net.Socket
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/**
 * Forge's https certificate is normally one you made yourself, which nobody
 * vouches for. You're asked about it once; after that only that exact one works.
 */
object Certificates {
    data class Seen(val fingerprint: String, val valid: Boolean)

    fun fingerprint(certificate: X509Certificate): String =
        "sha256/" + Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(certificate.encoded), Base64.NO_WRAP)

    /** Looks at a server's certificate. Nothing is sent over the connection. */
    fun read(host: String, port: Int): Seen? = runCatching {
        val name = host.removeSurrounding("[", "]")
        Socket().use { plain ->
            plain.connect(InetSocketAddress(name, port), 5000)
            plain.soTimeout = 5000
            (factory(AcceptAny).createSocket(plain, name, port, true) as SSLSocket).use { socket ->
                socket.startHandshake()
                val chain = socket.session.peerCertificates.map { it as X509Certificate }.toTypedArray()
                val vouchedFor = runCatching { systemTrust().checkServerTrusted(chain, chain[0].publicKey.algorithm) }.isSuccess
                Seen(fingerprint(chain[0]), vouchedFor && HttpsURLConnection.getDefaultHostnameVerifier().verify(name, socket.session))
            }
        }
    }.getOrNull()

    /** For saving files from a server whose certificate was accepted earlier. */
    fun only(fingerprint: String): SSLSocketFactory = factory(object : Unchecked() {
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
            if (fingerprint(chain[0]) != fingerprint) throw CertificateException("Not the certificate you trusted")
        }
    })

    fun acceptAny(): SSLSocketFactory = factory(AcceptAny)

    private fun factory(trust: X509TrustManager) =
        SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }.socketFactory

    private fun systemTrust(): X509TrustManager =
        TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
            .apply { init(null as KeyStore?) }.trustManagers.filterIsInstance<X509TrustManager>().first()

    @SuppressLint("CustomX509TrustManager")
    private abstract class Unchecked : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = Unit
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    /** Only for reading a certificate, and for this phone talking to itself. */
    @SuppressLint("TrustAllX509TrustManager")
    private object AcceptAny : Unchecked() {
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) = Unit
    }
}
