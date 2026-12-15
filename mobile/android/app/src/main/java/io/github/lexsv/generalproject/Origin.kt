package io.github.lexsv.generalproject

import java.net.URI

internal class Origin private constructor(val url: String) {
    fun permits(link: String) = runCatching {
        val uri = URI(link)
        !link.contains('\\') && uri.rawUserInfo == null &&
            canonical(uri) == url
    }.getOrDefault(false)

    companion object {
        private fun canonical(uri: URI): String {
            val host = requireNotNull(uri.host).lowercase()
            require('.' in host && !host.endsWith('.') && host.length <= 253)
            val port = uri.port
            require(port == -1 || port in 1..65535)
            require(uri.rawAuthority.lowercase() == host + if (port < 0) "" else ":$port")
            return uri.scheme.lowercase() + "://" + host +
                if (port < 0 || port == 443 && uri.scheme == "https") "" else ":$port"
        }

        fun parse(input: String, debug: Boolean): Origin? = runCatching {
            val uri = URI(input.trim())
            require(uri.rawPath in listOf("", "/") && uri.rawQuery == null && uri.rawFragment == null)
            val url = canonical(uri)
            require(uri.scheme == "https" || debug && url == "http://127.0.0.1:18585")
            Origin(url)
        }.getOrNull()
    }
}
