.PHONY: test package

test:
	node --test "tests/**/*.test.js"

package:
	zip -r yt-playlist-duration-sorter.zip manifest.json _locales src
