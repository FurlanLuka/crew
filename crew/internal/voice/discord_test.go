package voice

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const goodToken = "bot-token-test"

// allPerms is View Channel | Send Messages | Attach Files.
const allPerms = "35840"

type fakeDiscord struct {
	guilds   []discordGuild
	channels map[string][]discordChannel
	auth     []string
	paths    []string
}

func (f *fakeDiscord) serve(t *testing.T) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.auth = append(f.auth, r.Header.Get("Authorization"))
		if r.Header.Get("Authorization") != "Bot "+goodToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		path := strings.TrimPrefix(r.URL.Path, "/api/v10")
		f.paths = append(f.paths, path)
		switch {
		case path == "/users/@me":
			json.NewEncoder(w).Encode(map[string]string{"id": "900", "username": "crew"})
		case path == "/users/@me/guilds":
			json.NewEncoder(w).Encode(f.guilds)
		case strings.HasSuffix(path, "/channels"):
			id := strings.TrimSuffix(strings.TrimPrefix(path, "/guilds/"), "/channels")
			json.NewEncoder(w).Encode(f.channels[id])
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	saved := discordAPI
	discordAPI = srv.URL + "/api/v10"
	t.Cleanup(func() { discordAPI = saved })
}

func oneGuild() *fakeDiscord {
	return &fakeDiscord{
		guilds: []discordGuild{{ID: "155", Name: "Private", Permissions: allPerms}},
		channels: map[string][]discordChannel{"155": {
			{ID: "1", Name: "general", Type: 0},
			{ID: "2", Name: "General", Type: 2},
		}},
	}
}

func TestSetupDiscord_OneGuildOneChannel(t *testing.T) {
	keys := isolateKeys(t)
	f := oneGuild()
	f.serve(t)

	res, err := SetupDiscord("  "+goodToken+"\n", DiscordOptions{})
	if err != nil {
		t.Fatal(err)
	}

	want := DiscordConfig{Guild: "155", GuildName: "Private", Channel: "2", ChannelName: "General", TextChannel: "1", TextChannelName: "general"}
	if res.Config != want {
		t.Errorf("setup = %+v, want %+v", res, want)
	}
	data, err := os.ReadFile(filepath.Join(keys, "discord.key"))
	if err != nil || string(data) != goodToken+"\n" {
		t.Fatalf("key file %q (%v)", data, err)
	}
	if info, _ := os.Stat(filepath.Join(keys, "discord.key")); info.Mode().Perm() != 0o600 {
		t.Errorf("key mode %v, want 0600", info.Mode().Perm())
	}
	raw, err := os.ReadFile(DiscordFile())
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]string
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	wantFields := map[string]string{"guild": "155", "channel": "2", "channel_name": "General", "guild_name": "Private", "text_channel": "1", "text_channel_name": "general"}
	for k, v := range wantFields {
		if fields[k] != v {
			t.Errorf("discord.json %s = %q, want %q", k, fields[k], v)
		}
	}
	if len(fields) != len(wantFields) {
		t.Errorf("discord.json fields %v", fields)
	}
	for _, a := range f.auth {
		if a != "Bot "+goodToken {
			t.Errorf("Authorization %q", a)
		}
	}
	for _, path := range f.paths {
		if path == "/guilds/155" {
			t.Error("setup looked up the server's owner")
		}
	}
}

func TestSetupDiscord_RejectedSavesNothing(t *testing.T) {
	keys := isolateKeys(t)
	oneGuild().serve(t)

	_, err := SetupDiscord("wrong", DiscordOptions{})

	if !errors.Is(err, ErrDiscordRejected) {
		t.Fatalf("err = %v, want rejected", err)
	}
	if _, err := os.Stat(filepath.Join(keys, "discord.key")); !os.IsNotExist(err) {
		t.Error("a rejected token was saved")
	}
	if _, err := os.Stat(DiscordFile()); !os.IsNotExist(err) {
		t.Error("discord.json written for a rejected token")
	}
}

func TestSetupDiscord_KeyNotAskedOnFirstStart(t *testing.T) {
	isolateKeys(t)
	if IsKeyName(DiscordKey) {
		t.Error("discord is one of KeyNames: the first crew server would ask for it")
	}
}

func twoGuilds() *fakeDiscord {
	f := oneGuild()
	f.guilds = append(f.guilds, discordGuild{ID: "377", Name: "Work", Permissions: allPerms})
	f.channels["377"] = []discordChannel{{ID: "7", Name: "Standup", Type: 2}}
	return f
}

func TestSetupDiscord_SeveralGuildsNeedGuild(t *testing.T) {
	isolateKeys(t)
	twoGuilds().serve(t)

	_, err := SetupDiscord(goodToken, DiscordOptions{})

	if err == nil || !strings.Contains(err.Error(), "--guild") ||
		!strings.Contains(err.Error(), "155\tPrivate") || !strings.Contains(err.Error(), "377\tWork") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(DiscordFile()); !os.IsNotExist(err) {
		t.Error("discord.json written without a server")
	}
	if got := SavedDiscordToken(); got != goodToken {
		t.Errorf("saved token %q: a rerun with --guild would need a paste", got)
	}
}

func TestSetupDiscord_GuildPicks(t *testing.T) {
	isolateKeys(t)
	twoGuilds().serve(t)

	res, err := SetupDiscord(goodToken, DiscordOptions{Guild: "377"})

	if err != nil {
		t.Fatal(err)
	}
	// Standup is the only channel and a voice one: its chat takes the messages.
	if res.Config.Guild != "377" || res.Config.Channel != "7" || res.Config.TextChannel != "" {
		t.Errorf("config %+v", res.Config)
	}
}

func TestSetupDiscord_NoGuild(t *testing.T) {
	isolateKeys(t)
	f := oneGuild()
	f.guilds = []discordGuild{}
	f.serve(t)

	_, err := SetupDiscord(goodToken, DiscordOptions{})

	if err == nil || !strings.Contains(err.Error(), "invite") {
		t.Fatalf("err = %v", err)
	}
}

func TestSetupDiscord_VoiceOSChannelPreferred(t *testing.T) {
	isolateKeys(t)
	f := oneGuild()
	f.channels["155"] = append(f.channels["155"], discordChannel{ID: "3", Name: "voice os", Type: 2})
	f.serve(t)

	res, err := SetupDiscord(goodToken, DiscordOptions{})

	if err != nil {
		t.Fatal(err)
	}
	if res.Config.Channel != "3" || res.Config.ChannelName != "voice os" {
		t.Errorf("channel %s (%s), want voice os (3)", res.Config.ChannelName, res.Config.Channel)
	}
}

func severalChannels() *fakeDiscord {
	f := oneGuild()
	f.channels["155"] = append(f.channels["155"], discordChannel{ID: "4", Name: "Gaming", Type: 2})
	return f
}

func TestSetupDiscord_SeveralVoiceChannelsTakeTheFirst(t *testing.T) {
	isolateKeys(t)
	severalChannels().serve(t)

	res, err := SetupDiscord(goodToken, DiscordOptions{})

	if err != nil {
		t.Fatal(err)
	}
	if res.Config.Channel != "4" || res.Config.TextChannel != "1" {
		t.Errorf("config %+v, want Gaming (4) recorded and #general (1) for messages", res.Config)
	}
}

func TestSetupDiscord_RerunKeepsTheSavedVoiceChannel(t *testing.T) {
	isolateKeys(t)
	f := severalChannels()
	f.serve(t)
	if _, err := SetupDiscord(goodToken, DiscordOptions{Channel: "General"}); err != nil {
		t.Fatal(err)
	}

	// A "Voice OS" channel made since would win a first setup; a rerun keeps the one picked.
	f.channels["155"] = append(f.channels["155"], discordChannel{ID: "3", Name: "Voice OS", Type: 2})
	res, err := SetupDiscord(goodToken, DiscordOptions{})

	if err != nil || res.Config.Channel != "2" || res.Config.ChannelName != "General" {
		t.Errorf("rerun picked %+v (%v), want General (2) kept", res.Config, err)
	}
}

func TestSetupDiscord_SavedVoiceChannelGoneOrOtherServerIsNotKept(t *testing.T) {
	isolateKeys(t)
	f := severalChannels()
	f.serve(t)

	for _, saved := range []DiscordConfig{
		{Guild: "155", GuildName: "Private", Channel: "88", ChannelName: "deleted"},
		{Guild: "999", GuildName: "Other", Channel: "2", ChannelName: "General"},
	} {
		if err := writeDiscordConfig(saved); err != nil {
			t.Fatal(err)
		}
		res, err := SetupDiscord(goodToken, DiscordOptions{})
		if err != nil || res.Config.Channel != "4" {
			t.Errorf("saved %+v → %+v (%v), want the default Gaming (4)", saved, res.Config, err)
		}
	}
}

func TestSetupDiscord_ChannelByNameAndID(t *testing.T) {
	isolateKeys(t)
	severalChannels().serve(t)

	for _, want := range []string{"gaming", "4"} {
		res, err := SetupDiscord(goodToken, DiscordOptions{Channel: want})
		if err != nil {
			t.Fatalf("--channel=%s: %v", want, err)
		}
		if res.Config.Channel != "4" || res.Config.ChannelName != "Gaming" {
			t.Errorf("--channel=%s picked %+v", want, res.Config)
		}
	}
	if _, err := SetupDiscord(goodToken, DiscordOptions{Channel: "1"}); err == nil {
		t.Error("--channel picked a text channel")
	}
}

func TestSetupDiscord_MissingAttachFiles(t *testing.T) {
	isolateKeys(t)
	f := oneGuild()
	f.guilds[0].Permissions = "3072" // View Channel | Send Messages
	f.serve(t)

	_, err := SetupDiscord(goodToken, DiscordOptions{})

	if err == nil || !strings.Contains(err.Error(), "lacks Attach Files on") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(DiscordFile()); !os.IsNotExist(err) {
		t.Error("discord.json written for a bot that cannot post")
	}
}

func TestSetupDiscord_AdministratorPasses(t *testing.T) {
	isolateKeys(t)
	f := oneGuild()
	f.guilds[0].Permissions = "8"
	f.serve(t)

	if _, err := SetupDiscord(goodToken, DiscordOptions{}); err != nil {
		t.Fatal(err)
	}
}

func TestDiscordStatusRows_NotSetUp(t *testing.T) {
	isolateKeys(t)

	report, err := InspectDiscord()
	if err != nil {
		t.Fatal(err)
	}

	got := DiscordStatusRows(report)
	want := [][2]string{
		{"setup", "not set up (crew server discord setup)"},
		{"token", "missing"},
	}
	if !equalRows(got, want) {
		t.Errorf("rows\n%v\nwant\n%v", got, want)
	}
}

func TestDiscordStatusRows_SetUp(t *testing.T) {
	isolateKeys(t)
	oneGuild().serve(t)
	if _, err := SetupDiscord(goodToken, DiscordOptions{}); err != nil {
		t.Fatal(err)
	}
	report, err := InspectDiscord()
	if err != nil {
		t.Fatal(err)
	}

	want := [][2]string{
		{"setup", "ready"},
		{"token", "set"},
		{"server", "Private (155)"},
		{"messages", "#general (1)"},
		{"voice channel", "General (2)"},
	}
	if got := DiscordStatusRows(report); !equalRows(got, want) {
		t.Errorf("rows\n%v\nwant\n%v", got, want)
	}

	data, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	wantJSON := `{"set_up":true,"token":true,"config":{"guild":"155","channel":"2","channel_name":"General","guild_name":"Private","text_channel":"1","text_channel_name":"general"}}`
	if string(data) != wantJSON {
		t.Errorf("json\n%s\nwant\n%s", data, wantJSON)
	}
}

func TestDiscordReport_JSONWithNothing(t *testing.T) {
	isolateKeys(t)

	report, err := InspectDiscord()
	if err != nil {
		t.Fatal(err)
	}

	data, _ := json.Marshal(report)
	if string(data) != `{"set_up":false,"token":false,"config":null}` {
		t.Errorf("json %s", data)
	}
}

func TestRemoveDiscord(t *testing.T) {
	keys := isolateKeys(t)
	oneGuild().serve(t)
	if _, err := SetupDiscord(goodToken, DiscordOptions{}); err != nil {
		t.Fatal(err)
	}

	removed, err := RemoveDiscord()

	if err != nil {
		t.Fatal(err)
	}
	if len(removed) != 2 || removed[0] != DiscordFile() || removed[1] != filepath.Join(keys, "discord.key") {
		t.Errorf("removed %v", removed)
	}
	again, err := RemoveDiscord()
	if err != nil || len(again) != 0 {
		t.Errorf("second off: %v %v", again, err)
	}
}

// Discord voice's status file outlives the voice it reported on: turning
// Discord off takes it too.
func TestRemoveDiscord_TakesTheOldVoiceStatus(t *testing.T) {
	isolateKeys(t)
	os.MkdirAll(Dir(), 0o755)
	os.WriteFile(discordStatusFile(), []byte(`{"connected":true}`), 0o644)

	removed, err := RemoveDiscord()

	if err != nil || len(removed) != 1 || removed[0] != discordStatusFile() {
		t.Errorf("removed %v %v, want the status file", removed, err)
	}
	again, err := RemoveDiscord()
	if err != nil || len(again) != 0 {
		t.Errorf("second off: %v %v", again, err)
	}
}

func equalRows(a, b [][2]string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestSetupDiscord_UnknownGuildListsGuilds(t *testing.T) {
	isolateKeys(t)
	twoGuilds().serve(t)

	_, err := SetupDiscord(goodToken, DiscordOptions{Guild: "999"})

	if err == nil || !strings.Contains(err.Error(), "999") ||
		!strings.Contains(err.Error(), "155\tPrivate") || !strings.Contains(err.Error(), "377\tWork") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(DiscordFile()); !os.IsNotExist(err) {
		t.Error("discord.json written for an unknown server")
	}
}

func TestSetupDiscord_OnlyTextChannels(t *testing.T) {
	isolateKeys(t)
	f := oneGuild()
	f.channels["155"] = []discordChannel{{ID: "1", Name: "general", Type: 0}}
	f.serve(t)

	res, err := SetupDiscord(goodToken, DiscordOptions{})

	if err != nil {
		t.Fatal(err)
	}
	want := DiscordConfig{Guild: "155", GuildName: "Private", TextChannel: "1", TextChannelName: "general"}
	if res.Config != want {
		t.Errorf("config %+v, want %+v", res.Config, want)
	}
}

func TestSetupDiscord_NoChannelToPostIn(t *testing.T) {
	isolateKeys(t)
	f := oneGuild()
	f.channels["155"] = []discordChannel{{ID: "3", Name: "category", Type: 4}}
	f.serve(t)

	_, err := SetupDiscord(goodToken, DiscordOptions{})

	if err == nil || !strings.Contains(err.Error(), "Private has no text channel") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(DiscordFile()); !os.IsNotExist(err) {
		t.Error("discord.json written for a server with nowhere to post")
	}
}

func TestSetupDiscord_VoiceChatNeedsAVoiceChannel(t *testing.T) {
	isolateKeys(t)
	f := oneGuild()
	f.channels["155"] = []discordChannel{{ID: "1", Name: "general", Type: 0}}
	f.serve(t)

	_, err := SetupDiscord(goodToken, DiscordOptions{TextChannel: TextChannelVoice})

	if err == nil || !strings.Contains(err.Error(), "no voice channel") {
		t.Fatalf("err = %v", err)
	}
}

func TestSetupDiscord_KeptVoiceChatStays(t *testing.T) {
	isolateKeys(t)
	oneGuild().serve(t)
	if _, err := SetupDiscord(goodToken, DiscordOptions{TextChannel: TextChannelVoice}); err != nil {
		t.Fatal(err)
	}

	res, err := SetupDiscord(goodToken, DiscordOptions{})

	if err != nil || res.Config.TextChannel != "" || res.Config.Channel != "2" {
		t.Errorf("a rerun moved the messages off the voice chat: %+v (%v)", res.Config, err)
	}
}

func TestDefaultTextChannel(t *testing.T) {
	voice := discordChannel{ID: "2", Name: "General", Type: discordVoiceChannel}
	cases := []struct {
		name     string
		channels []discordChannel
		voice    discordChannel
		want     string
	}{
		{"voice-os first", []discordChannel{
			{ID: "1", Name: "general", Position: 0},
			{ID: "5", Name: "crew", Position: 1},
			{ID: "6", Name: "voice-os", Position: 2},
		}, voice, "6"},
		{"then crew", []discordChannel{
			{ID: "1", Name: "general", Position: 0},
			{ID: "5", Name: "Crew", Position: 1},
		}, voice, "5"},
		{"then the first as listed", []discordChannel{
			{ID: "1", Name: "alpha", Position: 3},
			{ID: "8", Name: "zeta", Position: 1},
			{ID: "9", Name: "news", Type: discordAnnouncementChannel, Position: 2},
		}, voice, "8"},
		{"a voice channel's chat when there is no text channel", []discordChannel{voice}, voice, ""},
	}
	for _, c := range cases {
		got, err := defaultTextChannel(c.channels, "Private", c.voice)
		if err != nil || got.ID != c.want {
			t.Errorf("%s: got %+v (%v), want %q", c.name, got, err, c.want)
		}
	}
	if _, err := defaultTextChannel(nil, "Private", discordChannel{}); err == nil {
		t.Error("no channel at all was accepted")
	}
}

func TestSetupDiscord_UnparseablePermissionsNameAll(t *testing.T) {
	isolateKeys(t)
	f := oneGuild()
	f.guilds[0].Permissions = "not-a-number"
	f.serve(t)

	_, err := SetupDiscord(goodToken, DiscordOptions{})

	if err == nil {
		t.Fatal("setup passed with unreadable permissions")
	}
	if !strings.Contains(err.Error(), "lacks View Channel, Send Messages, Attach Files on Private") {
		t.Fatalf("err = %v, want all three permissions named", err)
	}
	if _, err := os.Stat(DiscordFile()); !os.IsNotExist(err) {
		t.Error("discord.json written with unreadable permissions")
	}
}

func TestSetupDiscord_ServerErrorIsNotRejection(t *testing.T) {
	keys := isolateKeys(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	saved := discordAPI
	discordAPI = srv.URL + "/api/v10"
	t.Cleanup(func() { discordAPI = saved })

	_, err := SetupDiscord(goodToken, DiscordOptions{})

	if err == nil || errors.Is(err, ErrDiscordRejected) || !strings.Contains(err.Error(), "500") {
		t.Fatalf("err = %v, want a 500 that is not a rejection", err)
	}
	if _, err := os.Stat(filepath.Join(keys, "discord.key")); !os.IsNotExist(err) {
		t.Error("a token Discord never checked was saved")
	}
}

// discordFiles is the contract shared with Voice OS:
// voiceos/src/discord reads the same fixture.
func discordConfigFixture(t *testing.T) json.RawMessage {
	t.Helper()
	data, err := os.ReadFile("../../../voiceos/test/fixtures/shared/discord-files.json")
	if err != nil {
		t.Fatal(err)
	}
	var files struct {
		Config json.RawMessage `json:"config"`
	}
	if err := json.Unmarshal(data, &files); err != nil {
		t.Fatal(err)
	}
	return files.Config
}

func TestDiscordConfig_SharedFixtureRoundTrips(t *testing.T) {
	raw := discordConfigFixture(t)
	var cfg DiscordConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}

	out, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}

	var want, got map[string]any
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("round trip\n%v\nwant\n%v", got, want)
	}
}

func TestInspectDiscord_SharedFixtureConfig(t *testing.T) {
	isolateKeys(t)
	config := discordConfigFixture(t)
	if err := os.MkdirAll(Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(DiscordFile(), config, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := SaveKey(DiscordKey, goodToken); err != nil {
		t.Fatal(err)
	}

	report, err := InspectDiscord()
	if err != nil {
		t.Fatal(err)
	}

	want := [][2]string{
		{"setup", "ready"},
		{"token", "set"},
		{"server", "Home (1001)"},
		{"messages", "the voice channel's chat (2002)"},
		{"voice channel", "Voice OS (2002)"},
	}
	if got := DiscordStatusRows(report); !equalRows(got, want) {
		t.Errorf("rows\n%v\nwant\n%v", got, want)
	}
}
