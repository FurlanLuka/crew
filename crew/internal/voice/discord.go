package voice

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/debug"
)

// DiscordKey is the bot token's key file. It is not in KeyNames: Discord is
// optional, so the first `crew server` must never ask for it.
const DiscordKey = "discord"

// discordAPI is a var so tests point it at a local server.
var discordAPI = "https://discord.com/api/v10"

var discordClient = &http.Client{Timeout: 10 * time.Second}

// ErrDiscordRejected is Discord saying no to the token itself.
var ErrDiscordRejected = errors.New("Discord rejected that token — copy it again from your app's Bot tab (Reset Token) and rerun crew server discord setup")

// The bits crew server discord send needs to post; Administrator grants all of them.
const (
	permAdministrator = 1 << 3
	permViewChannel   = 1 << 10
	permSendMessages  = 1 << 11
	permAttachFiles   = 1 << 15
)

type discordPerm struct {
	bit  uint64
	name string
}

// preferredChannel is the voice channel picked over any other; its chat is where messages go only
// when the developer asks for it or the server has no text channel.
const preferredChannel = "Voice OS"

// preferredTextChannels are picked, in this order, over the server's other text channels. Discord
// spells a text channel "voice-os", so names are compared as textChannelKey reads them.
var preferredTextChannels = []string{"voice os", "crew"}

const (
	discordTextChannel         = 0
	discordVoiceChannel        = 2
	discordAnnouncementChannel = 5
)

// TextChannelVoice is --text-channel's word for "back to the voice channel's own chat".
const TextChannelVoice = "voice"

// What crew server discord send needs to post; setup refuses a bot without them.
var sendPerms = []discordPerm{
	{permViewChannel, "View Channel"},
	{permSendMessages, "Send Messages"},
	{permAttachFiles, "Attach Files"},
}

// DiscordConfig is discord.json: the server, the text channel messages go to and, when the server
// has one, a voice channel whose chat can take them instead.
type DiscordConfig struct {
	Guild       string `json:"guild"`
	Channel     string `json:"channel,omitempty"`
	ChannelName string `json:"channel_name,omitempty"`
	GuildName   string `json:"guild_name"`
	// The Discord user a pre-8.0 setup looked up for voice; read from old files, never written.
	Owner string `json:"owner,omitempty"`
	// Where crew server discord send posts; empty is the voice channel's own chat.
	TextChannel     string `json:"text_channel,omitempty"`
	TextChannelName string `json:"text_channel_name,omitempty"`
}

// MessagesChannel is where a sent message goes: the text channel picked, else the voice channel's
// own chat (every voice channel has one). Pure.
func MessagesChannel(cfg DiscordConfig) (id, name string) {
	if cfg.TextChannel != "" {
		return cfg.TextChannel, cfg.TextChannelName
	}
	return cfg.Channel, cfg.ChannelName
}

type DiscordOptions struct {
	Guild   string
	Channel string
	// Empty keeps the text channel already picked; TextChannelVoice goes back to the voice chat.
	TextChannel string
}

// DiscordSetup is what setup decided, for the caller to say.
type DiscordSetup struct {
	Config DiscordConfig
}

// DiscordReport is `crew server discord status`: nil parts are absent.
type DiscordReport struct {
	SetUp  bool           `json:"set_up"`
	Token  bool           `json:"token"`
	Config *DiscordConfig `json:"config"`
}

type discordGuild struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Permissions string `json:"permissions"`
}

type discordChannel struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Type     int    `json:"type"`
	Position int    `json:"position"`
}

func DiscordFile() string { return filepath.Join(Dir(), "discord.json") }

// SavedDiscordToken is the token kept from an earlier setup, or "".
func SavedDiscordToken() string { return readKey(DiscordKey) }

// discordGet is every call to Discord. The token is never logged.
func discordGet(token, path string, out any) error {
	req, err := http.NewRequest(http.MethodGet, discordAPI+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bot "+token)
	debug.Log("voice", "discord: GET %s", path)
	resp, err := discordClient.Do(req)
	if err != nil {
		debug.Log("voice", "discord: GET %s: %v", path, err)
		return fmt.Errorf("could not reach Discord: %w", err)
	}
	defer resp.Body.Close()
	debug.Log("voice", "discord: GET %s: %d", path, resp.StatusCode)
	switch {
	case path == "/users/@me" && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden):
		return ErrDiscordRejected
	case resp.StatusCode < 200 || resp.StatusCode >= 300:
		return fmt.Errorf("Discord answered %d to GET %s", resp.StatusCode, path)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// SetupDiscord checks the token with Discord, saves it once Discord takes it
// (so a rerun with --guild or --channel needs no paste), then decides the
// server and the channel, and writes discord.json only when both are decided and
// the bot may post there.
func SetupDiscord(token string, opts DiscordOptions) (DiscordSetup, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return DiscordSetup{}, errors.New("no token given")
	}
	var bot struct {
		ID string `json:"id"`
	}
	if err := discordGet(token, "/users/@me", &bot); err != nil {
		return DiscordSetup{}, err
	}
	if err := SaveKey(DiscordKey, token); err != nil {
		return DiscordSetup{}, err
	}

	var guilds []discordGuild
	if err := discordGet(token, "/users/@me/guilds", &guilds); err != nil {
		return DiscordSetup{}, err
	}
	guild, err := pickGuild(guilds, opts.Guild)
	if err != nil {
		return DiscordSetup{}, err
	}
	if missing := missingPerms(guild.Permissions, sendPerms); len(missing) > 0 {
		return DiscordSetup{}, fmt.Errorf("the bot lacks %s on %s — give its role %s, or invite it again with View Channel, Send Messages and Attach Files",
			strings.Join(missing, ", "), guild.Name, strings.Join(missing, ", "))
	}

	var channels []discordChannel
	if err := discordGet(token, "/guilds/"+guild.ID+"/channels", &channels); err != nil {
		return DiscordSetup{}, err
	}
	kept, err := readJSONFile[DiscordConfig](DiscordFile())
	if err != nil {
		return DiscordSetup{}, err
	}
	voice, err := pickVoiceChannel(channels, guild.ID, guild.Name, opts.Channel, kept)
	if err != nil {
		return DiscordSetup{}, err
	}
	text, err := decideTextChannel(channels, guild, opts.TextChannel, voice, kept)
	if err != nil {
		return DiscordSetup{}, err
	}

	cfg := DiscordConfig{Guild: guild.ID, GuildName: guild.Name, Channel: voice.ID, ChannelName: voice.Name, TextChannel: text.ID, TextChannelName: text.Name}
	if err := writeDiscordConfig(cfg); err != nil {
		return DiscordSetup{}, err
	}
	return DiscordSetup{Config: cfg}, nil
}

func pickGuild(guilds []discordGuild, want string) (discordGuild, error) {
	if want != "" {
		for _, g := range guilds {
			if g.ID == want {
				return g, nil
			}
		}
		if len(guilds) == 0 {
			return discordGuild{}, fmt.Errorf("the bot is in no server — invite it to %s first (OAuth2 → URL Generator: bot, with View Channel, Send Messages, Attach Files)", want)
		}
		return discordGuild{}, fmt.Errorf("the bot is not in server %s; it is in:\n%s", want, guildList(guilds))
	}
	switch len(guilds) {
	case 0:
		return discordGuild{}, errors.New("the bot is in no server yet — invite it to yours (Developer Portal → OAuth2 → URL Generator: scope bot, with View Channel, Send Messages, Attach Files), then rerun")
	case 1:
		return guilds[0], nil
	}
	return discordGuild{}, fmt.Errorf("the bot is in %d servers — say which with --guild=<id>:\n%s", len(guilds), guildList(guilds))
}

func guildList(guilds []discordGuild) string {
	lines := make([]string, 0, len(guilds))
	for _, g := range guilds {
		lines = append(lines, g.ID+"\t"+g.Name)
	}
	return strings.Join(lines, "\n")
}

// pickVoiceChannel: --channel by id or name; else the one an earlier setup on this server picked,
// while it still exists (a rerun for another reason never moves the bot); else "Voice OS"; else the
// first voice channel by name; else none, which is fine — messages go to a text channel. Pure.
func pickVoiceChannel(all []discordChannel, guildID, guildName, want string, kept *DiscordConfig) (discordChannel, error) {
	var voice []discordChannel
	for _, c := range all {
		if c.Type == discordVoiceChannel {
			voice = append(voice, c)
		}
	}
	sort.SliceStable(voice, func(i, j int) bool { return voice[i].Name < voice[j].Name })
	want = strings.TrimSpace(want)
	if want != "" {
		for _, c := range voice {
			if c.ID == want || strings.EqualFold(c.Name, want) {
				return c, nil
			}
		}
		if len(voice) == 0 {
			return discordChannel{}, fmt.Errorf("no voice channel %q on %s: it has none", want, guildName)
		}
		return discordChannel{}, fmt.Errorf("no voice channel %q on %s; its voice channels:\n%s", want, guildName, channelList(voice))
	}
	if kept != nil && kept.Guild == guildID && kept.Channel != "" {
		for _, c := range voice {
			if c.ID == kept.Channel {
				return c, nil
			}
		}
	}
	for _, c := range voice {
		if strings.EqualFold(c.Name, preferredChannel) {
			return c, nil
		}
	}
	if len(voice) > 0 {
		return voice[0], nil
	}
	return discordChannel{}, nil
}

func channelList(channels []discordChannel) string {
	lines := make([]string, 0, len(channels))
	for _, c := range channels {
		lines = append(lines, c.ID+"\t"+c.Name)
	}
	return strings.Join(lines, "\n")
}

// decideTextChannel: --text-channel by name or id among the channels a message can go to; "voice"
// is the voice channel's own chat; nothing given keeps the one an earlier setup on this server picked
// (a rerun for another reason never moves where messages go), else defaultTextChannel. Setup has
// already checked the bot may post. An empty channel back is the voice channel's chat. Pure.
func decideTextChannel(all []discordChannel, guild discordGuild, want string, voice discordChannel, kept *DiscordConfig) (discordChannel, error) {
	want = strings.TrimSpace(want)
	if strings.EqualFold(want, TextChannelVoice) {
		if voice.ID == "" {
			return discordChannel{}, fmt.Errorf("%s has no voice channel whose chat could take messages; pick a text channel with --text-channel=<name|id>", guild.Name)
		}
		return discordChannel{}, nil
	}
	if want != "" {
		postable := MessageChannels(all)
		if c, ok := findMessageChannel(postable, strings.TrimPrefix(want, "#")); ok {
			return c, nil
		}
		return discordChannel{}, fmt.Errorf("no channel %q on %s to post in; its channels:\n%s", want, guild.Name, channelList(postable))
	}
	if kept != nil && kept.Guild == guild.ID {
		switch {
		case kept.TextChannel != "":
			return discordChannel{ID: kept.TextChannel, Name: kept.TextChannelName}, nil
		case voice.ID != "":
			return discordChannel{}, nil
		}
	}
	return defaultTextChannel(all, guild.Name, voice)
}

// defaultTextChannel: a text channel named "Voice OS" (voice-os) or "crew", else the first text
// channel as Discord lists them, else the voice channel's chat when there is no text channel. Pure.
func defaultTextChannel(all []discordChannel, guildName string, voice discordChannel) (discordChannel, error) {
	var text []discordChannel
	for _, c := range all {
		if c.Type == discordTextChannel || c.Type == discordAnnouncementChannel {
			text = append(text, c)
		}
	}
	sort.SliceStable(text, func(i, j int) bool {
		if text[i].Position != text[j].Position {
			return text[i].Position < text[j].Position
		}
		return text[i].Name < text[j].Name
	})
	for _, name := range preferredTextChannels {
		for _, c := range text {
			if textChannelKey(c.Name) == name {
				return c, nil
			}
		}
	}
	switch {
	case len(text) > 0:
		return text[0], nil
	case voice.ID != "":
		return discordChannel{}, nil
	}
	return discordChannel{}, fmt.Errorf("%s has no text channel — create one (one named voice-os or crew is picked first), then rerun", guildName)
}

// textChannelKey reads "voice-os", "Voice OS" and "voice_os" as one name.
func textChannelKey(name string) string {
	return strings.ToLower(strings.NewReplacer("-", " ", "_", " ").Replace(strings.TrimSpace(name)))
}

// findMessageChannel: by id, then the name as written, then the name in any case — a text channel
// before a voice channel of the same name ("general" the text channel over "General" the voice one).
func findMessageChannel(postable []discordChannel, want string) (discordChannel, bool) {
	matches := []func(discordChannel) bool{
		func(c discordChannel) bool { return c.ID == want },
		func(c discordChannel) bool { return c.Name == want },
		func(c discordChannel) bool { return c.Type != discordVoiceChannel && strings.EqualFold(c.Name, want) },
		func(c discordChannel) bool { return strings.EqualFold(c.Name, want) },
	}
	for _, match := range matches {
		for _, c := range postable {
			if match(c) {
				return c, true
			}
		}
	}
	return discordChannel{}, false
}

// MessageChannels are the channels a message can go to: text and announcement channels, and the voice
// channels' own chats. Sorted by name. Pure.
func MessageChannels(all []discordChannel) []discordChannel {
	var out []discordChannel
	for _, c := range all {
		switch c.Type {
		case discordTextChannel, discordAnnouncementChannel, discordVoiceChannel:
			out = append(out, c)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// missingPerms reads the bot's server-wide permissions; a channel overwrite that
// blocks it surfaces as Discord's error when crew server discord send posts.
func missingPerms(raw string, needed []discordPerm) []string {
	bits, err := strconv.ParseUint(raw, 10, 64)
	if err != nil {
		names := make([]string, 0, len(needed))
		for _, p := range needed {
			names = append(names, p.name)
		}
		return names
	}
	if bits&permAdministrator != 0 {
		return nil
	}
	var missing []string
	for _, p := range needed {
		if bits&p.bit == 0 {
			missing = append(missing, p.name)
		}
	}
	return missing
}

// writeDiscordConfig writes aside and renames in, so a reader never sees half a file.
func writeDiscordConfig(cfg DiscordConfig) error {
	if err := os.MkdirAll(Dir(), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(DiscordFile(), append(data, '\n')); err != nil {
		return err
	}
	debug.Log("voice", "discord.json: guild %s, messages to %s", cfg.Guild, firstID(cfg.TextChannel, cfg.Channel))
	return nil
}

func firstID(ids ...string) string {
	for _, id := range ids {
		if id != "" {
			return id
		}
	}
	return ""
}

func readJSONFile[T any](path string) (*T, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var v T
	if err := json.Unmarshal(data, &v); err != nil {
		return nil, fmt.Errorf("%s is not valid JSON: %w", path, err)
	}
	return &v, nil
}

func InspectDiscord() (DiscordReport, error) {
	cfg, err := readJSONFile[DiscordConfig](DiscordFile())
	if err != nil {
		return DiscordReport{}, err
	}
	token := SavedDiscordToken() != ""
	return DiscordReport{SetUp: cfg != nil && token, Token: token, Config: cfg}, nil
}

// DiscordStatusRows is the status table, <field>\t<value> per row. Pure.
func DiscordStatusRows(r DiscordReport) [][2]string {
	setup := "not set up (crew server discord setup)"
	switch {
	case r.SetUp:
		setup = "ready"
	case r.Config != nil:
		setup = "no token (crew server discord setup)"
	}
	token := "missing"
	if r.Token {
		token = "set"
	}
	rows := [][2]string{{"setup", setup}, {"token", token}}
	if r.Config == nil {
		return rows
	}
	rows = append(rows,
		[2]string{"server", r.Config.GuildName + " (" + r.Config.Guild + ")"},
		[2]string{"messages", describeMessagesChannel(*r.Config)},
	)
	if r.Config.Channel != "" {
		rows = append(rows, [2]string{"voice channel", r.Config.ChannelName + " (" + r.Config.Channel + ")"})
	}
	return rows
}

func describeMessagesChannel(cfg DiscordConfig) string {
	if cfg.TextChannel == "" {
		return "the voice channel's chat (" + cfg.Channel + ")"
	}
	return "#" + cfg.TextChannelName + " (" + cfg.TextChannel + ")"
}

// RemoveDiscord drops discord.json, the token and an old voice status file;
// it returns the paths it removed.
func RemoveDiscord() ([]string, error) {
	removed := []string{}
	for _, path := range []string{DiscordFile(), KeyPath(DiscordKey), discordStatusFile()} {
		debug.Log("voice", "discord off: rm %s", path)
		err := os.Remove(path)
		switch {
		case err == nil:
			removed = append(removed, path)
		case !os.IsNotExist(err):
			return removed, err
		}
	}
	return removed, nil
}
