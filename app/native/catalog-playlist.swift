// The public catalog tracks relationship in the link's own storefront. MusicKit supplies its
// developer token. This one-shot read uses neither a player's state nor the listener's library.
import Foundation
import MusicKit

typealias CatalogPage = (url: URL, data: Data)

func fetchCatalogPage(_ url: URL) async throws -> CatalogPage {
  let response = try await MusicDataRequest(urlRequest: URLRequest(url: url)).response()
  guard response.urlResponse.statusCode == 200, let finalURL = response.urlResponse.url else { throw URLError(.badServerResponse) }
  return (finalURL, response.data)
}

// Both the next link and the actual HTTP response must belong to this playlist's tracks.
// An offset must account for every occurrence so a cycle or a gap cannot look complete.
private func catalogPageURL(_ value: String, relativeTo base: URL, offset: Int?) -> URL? {
  guard value.utf8.count <= 2048, let url = URL(string: value, relativeTo: base)?.absoluteURL,
        let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
        parts.scheme == "https", parts.host?.lowercased() == "api.music.apple.com",
        parts.port == nil || parts.port == 443, parts.user == nil, parts.password == nil, parts.fragment == nil,
        parts.percentEncodedPath == base.path else { return nil }
  let query = parts.queryItems ?? []
  guard query.allSatisfy({ ["offset", "limit", "l"].contains($0.name) }) else { return nil }
  let limits = query.filter { $0.name == "limit" }
  if !limits.isEmpty {
    guard limits.count == 1, let value = limits[0].value, let limit = Int(value), (1...2000).contains(limit) else { return nil }
  }
  let offsets = query.filter { $0.name == "offset" }
  if let offset {
    if offsets.isEmpty { return offset == 0 ? url : nil }
    guard offsets.count == 1, offsets[0].value == String(offset) else { return nil }
  }
  return url
}

private func catalogLabel(_ input: Any?) -> String? {
  guard let raw = input as? String else { return nil }
  let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !text.isEmpty, text.utf8.count <= 1024, text.unicodeScalars.count <= 400,
        !text.unicodeScalars.contains(where: { $0.value < 32 || (127...159).contains($0.value) }) else { return nil }
  return text
}

private func catalogSong(_ value: Any) -> [String: String]? {
  guard let row = value as? [String: Any], row["type"] as? String == "songs",
        let id = row["id"] as? String, id.range(of: #"^[1-9][0-9]{0,19}\z"#, options: .regularExpression) != nil,
        let attributes = row["attributes"] as? [String: Any],
        let title = catalogLabel(attributes["name"]), let artist = catalogLabel(attributes["artistName"]) else { return nil }
  return ["id": id, "title": title, "artist": artist]
}

func readCatalogPlaylist(storefront: String, id: String, fetch: (URL) async throws -> CatalogPage = fetchCatalogPage) async -> [String: Any]? {
  guard storefront.range(of: #"^[a-z]{2}\z"#, options: .regularExpression) != nil,
        id.range(of: #"^pl\.[a-zA-Z0-9.-]{6,80}\z"#, options: .regularExpression) != nil,
        let endpoint = URL(string: "https://api.music.apple.com/v1/catalog/\(storefront)/playlists/\(id)/tracks?limit=100") else { return nil }
  let limit = 2000
  var url = endpoint
  var read = 0
  var tracks: [[String: String]] = []
  var expected: Int?
  var readable = true
  var receivedPage = false

  func result(complete: Bool = false) -> [String: Any]? {
    guard receivedPage else { return nil }
    return ["id": id, "storefront": storefront, "tracks": tracks, "complete": complete, "total": expected.map { $0 as Any } ?? NSNull()]
  }

  while !Task.isCancelled {
    guard let response = try? await fetch(url), !Task.isCancelled, response.data.count <= 8 * 1024 * 1024,
          catalogPageURL(response.url.absoluteString, relativeTo: endpoint, offset: read) != nil,
          let page = (try? JSONSerialization.jsonObject(with: response.data)) as? [String: Any],
          let rows = page["data"] as? [Any] else { return result() }
    if let href = page["href"] {
      guard let value = href as? String, catalogPageURL(value, relativeTo: endpoint, offset: nil) != nil else { return result() }
    }
    if receivedPage && rows.isEmpty { return result() }
    receivedPage = true
    for row in rows.prefix(limit - read) {
      read += 1
      if let song = catalogSong(row) { tracks.append(song) } else { readable = false }
    }
    if let errors = page["errors"], (errors as? [Any])?.isEmpty != true { return result() }
    if let meta = page["meta"], !(meta is NSNull), !(meta is [String: Any]) { return result() }
    if let raw = (page["meta"] as? [String: Any])?["total"] {
      guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), let count = raw as? Int,
            count >= read, expected == nil || expected == count else { expected = nil; return result() }
      expected = count
    }
    if expected.map({ $0 < read }) == true { expected = nil; return result() }
    guard read < limit else { return result() }
    guard let next = page["next"], !(next is NSNull) else {
      expected = expected ?? read
      return result(complete: readable && expected == read)
    }
    guard !rows.isEmpty, let link = next as? String,
          let nextURL = catalogPageURL(link, relativeTo: url, offset: read) else { return result() }
    url = nextURL
  }
  return result()
}
