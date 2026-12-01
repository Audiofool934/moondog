import Foundation

let playlistID = "pl.fictional001"
let path = "/v1/catalog/jp/playlists/" + playlistID + "/tracks"
func song(_ id: String, title: String = "Rain in Glass") -> [String: Any] {
  ["type": "songs", "id": id, "attributes": ["name": title, "artistName": "The Cartographers"]]
}
struct Page {
  let json: [String: Any]
  var final: String?
  init(_ json: [String: Any], final: String? = nil) { self.json = json; self.final = final }
}
func simulate(_ pages: [Page], region: String = "jp", playlist: String = playlistID) async -> (result: [String: Any]?, urls: [URL]) {
  var urls: [URL] = []
  let result = await readCatalogPlaylist(storefront: region, id: playlist) { url in
    urls.append(url)
    guard urls.count <= pages.count else { throw URLError(.notConnectedToInternet) }
    let fixture = pages[urls.count - 1]
    return (fixture.final.flatMap(URL.init(string:)) ?? url, try JSONSerialization.data(withJSONObject: fixture.json))
  }
  return (result, urls)
}
func expect(_ value: Bool, _ description: String) {
  if !value { fatalError(description) }
}
func ids(_ result: [String: Any]?) -> [String] {
  (result?["tracks"] as? [[String: String]])?.map { $0["id"] ?? "" } ?? []
}
@main enum Checks {
  static func main() async {
    let first = Page(["href": path, "data": [song("2"), song("7")], "next": path + "?offset=2&l=ja", "meta": ["total": 5]])
    let second = Page(["href": path, "data": [song("2"), song("1")], "next": "https://api.music.apple.com" + path + "?offset=4"])
    let third = Page(["data": [song("9", title: "Last item")]])
    let complete = await simulate([first, second, third])
    expect(complete.result?["complete"] as? Bool == true && complete.result?["total"] as? Int == 5, "complete exact count")
    expect(complete.result?["storefront"] as? String == "jp" && complete.result?["id"] as? String == playlistID, "link identity")
    expect(ids(complete.result) == ["2","7","2","1","9"], "keeps repeated occurrences in source order")
    expect((complete.result?["tracks"] as? [[String: String]])?.last == ["id":"9","title":"Last item","artist":"The Cartographers"], "normalized recording")
    expect(complete.urls.map(\.absoluteString) == ["https://api.music.apple.com" + path + "?limit=100",
      "https://api.music.apple.com" + path + "?offset=2&l=ja", "https://api.music.apple.com" + path + "?offset=4"], "official source storefront only")
    print("complete: 3 pages, JP storefront, 5 ordered occurrences, repeated ID preserved")

    let foreign = ["https://example.org" + path + "?offset=1", path.replacingOccurrences(of: "/jp/", with: "/us/") + "?offset=1",
      path.replacingOccurrences(of: playlistID, with: "pl.other0000") + "?offset=1", path + "/elsewhere?offset=1",
      "http://api.music.apple.com" + path + "?offset=1", "https://user@api.music.apple.com" + path + "?offset=1",
      "https://api.music.apple.com:80" + path + "?offset=1", path + "?offset=1#fragment", path + "?offset=0",
      path + "?offset=3", path + "?offset=1&offset=1", path + "?offset=1&limit=0", path + "?offset=1&filter%5Bid%5D=1"]
    for link in foreign {
      let rejected = await simulate([Page(["data":[song("1")],"next":link])])
      expect(rejected.urls.count == 1 && ids(rejected.result) == ["1"] && rejected.result?["complete"] as? Bool == false, "rejected continuation: " + link)
      expect(rejected.result?["total"] is NSNull, "unknown total encoded as null")
    }
    let cycle = await simulate([first, Page(["data":[song("8")], "next": path + "?offset=2"])])
    expect(cycle.urls.count == 2 && ids(cycle.result) == ["2","7","8"] && cycle.result?["complete"] as? Bool == false, "cyclic next")
    let redirected = await simulate([first, Page(["data":[song("9")]], final:"https://example.org" + path + "?offset=2")])
    expect(ids(redirected.result) == ["2","7"] && redirected.result?["complete"] as? Bool == false, "redirected response")
    let wrongBody = await simulate([first, Page(["href":"/v1/me/library/playlists/fixture/tracks", "data":[song("9")]])])
    expect(ids(wrongBody.result) == ["2","7"] && wrongBody.result?["complete"] as? Bool == false, "different response collection")
    print("continuations: rejected 13 foreign, filtered or incorrect offsets; detected cycle and wrong response identities")

    let missing = await simulate([])
    expect(missing.result == nil && missing.urls.count == 1, "first page failure")
    let failure = await simulate([first])
    expect(failure.result?["complete"] as? Bool == false && failure.result?["total"] as? Int == 5 && ids(failure.result) == ["2","7"], "lost second page")
    let emptyFollowup = await simulate([first, Page(["data":[]])])
    expect(emptyFollowup.result?["complete"] as? Bool == false, "empty promised page")
    let unreadable = await simulate([Page(["data":[song("1"), ["type":"music-videos","id":"2"], "broken", song("bad"), ["type":"songs","id":"3","attributes":["name":""]]], "next":path+"?offset=5"]),
      Page(["data":[song("1")]])])
    expect(unreadable.result?["complete"] as? Bool == false && ids(unreadable.result) == ["1","1"] && unreadable.result?["total"] as? Int == 6, "unsupported rows and later readable tracks")
    let errors = await simulate([Page(["data":[song("1")],"errors":[["status":"500"]]])])
    expect(errors.result?["complete"] as? Bool == false && ids(errors.result) == ["1"], "error envelope")
    let changed = await simulate([first, Page(["data":[song("9")], "meta":["total":4]])])
    expect(changed.result?["complete"] as? Bool == false && changed.result?["total"] is NSNull, "conflicting totals")
    let promised = await simulate([Page(["data":[song("1")],"meta":["total":2]])])
    expect(promised.result?["complete"] as? Bool == false && promised.result?["total"] as? Int == 2, "early end cannot satisfy source count")
    let empty = await simulate([Page(["data":[]])])
    expect(empty.result?["complete"] as? Bool == true && empty.result?["total"] as? Int == 0, "empty catalog playlist")
    let oversized = await simulate([Page(["data":[song("1"), song("2", title: String(repeating: "x", count: 5000)),
      song(String(repeating: "3", count: 40)), song("4", title: "Stray\u{001B}control"), song("5", title: "日本語")]])])
    expect(oversized.result?["complete"] as? Bool == false && ids(oversized.result) == ["1", "5"], "output contains only bounded public recording fields")
    let oversizedPage = await simulate([first, Page(["data":[song("9")],"unreturned":String(repeating: "x",count: 8 * 1024 * 1024)])])
    expect(oversizedPage.result?["complete"] as? Bool == false && ids(oversizedPage.result) == ["2","7"], "response too large")
    print("partial: first/later failures, lost rows, empty followup, explicit errors, unavailable tracks and contradictory totals")

    let overflow = await simulate([Page(["data": (1...2002).map { song(String($0)) }, "meta":["total":2050], "next": path + "?offset=2002"])])
    expect(overflow.urls.count == 1 && ids(overflow.result).count == 2000 && overflow.result?["complete"] as? Bool == false, "bounded at 2,000 rows")
    let exactLimit = await simulate([Page(["data": (1...2000).map { song(String($0)) }])])
    expect(exactLimit.result?["complete"] as? Bool == false, "at the cap also stays additive")
    let invalidID = await simulate([], playlist:"pl.abc/def")
    let invalidRegion = await simulate([], region:"JP\n")
    expect(invalidID.urls.isEmpty && invalidRegion.urls.isEmpty && invalidID.result == nil && invalidRegion.result == nil, "invalid args cause no request")
    print("boundaries: capped at 2,000 rows; invalid input made zero requests")
  }
}
