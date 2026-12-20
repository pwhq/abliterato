// Local GGUF inference over stdio. --chat is the one-shot qualification interface;
// --worker accepts one UTF-8 JSON line per completion and never opens a listener.
#include "llama.h"
#include "nlohmann/json.hpp"
#include <algorithm>
#include <chrono>
#include <iostream>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

using json = nlohmann::json;
using Clock = std::chrono::steady_clock;
constexpr int reply_limit = 1536;
constexpr int max_context = 16384;
constexpr int batch_size = 512;

struct Output {
    bool framed;
    int64_t id;

    void event(json data) const {
        data["id"] = id;
        std::cout << data.dump() << '\n' << std::flush;
    }
    void phase(const char *name) const {
        if (framed) event({{"phase", name}});
        else std::cerr << "abliterato:" << name << '\n';
    }
    void piece(const char *bytes, size_t n) const {
        if (framed) event({{"bytes", std::vector<unsigned char>(bytes, bytes + n)}});
        else std::cout.write(bytes, n).flush();
    }
};

struct Chat {
    std::unique_ptr<llama_model, decltype(&llama_model_free)> model{nullptr, llama_model_free};
    std::unique_ptr<llama_context, decltype(&llama_free)> ctx{nullptr, llama_free};
    std::string model_file, thread;
    std::vector<llama_token> evaluated;

    void load(const std::string &file, const Output &out) {
        if (model && model_file == file) return;
        out.phase("loading");
        ctx.reset();
        model.reset();
        evaluated.clear();
        model.reset(llama_model_load_from_file(file.c_str(), llama_model_default_params()));
        if (!model) throw std::runtime_error("Could not load this local GGUF model.");
        model_file = file;
    }

    int prepare(const std::vector<llama_token> &tokens, const std::string &next_thread) {
        const int count = static_cast<int>(tokens.size());
        if (!ctx || static_cast<int>(llama_n_ctx(ctx.get())) < count + reply_limit) {
            ctx.reset();
            auto params = llama_context_default_params();
            // ggml's default pool has four threads. Oversubscribing a one- or two-CPU
            // desktop can spend more time waiting at decode barriers than doing inference.
            const int cpus = static_cast<int>(std::max(1u, std::thread::hardware_concurrency()));
            params.n_threads = std::min(params.n_threads, cpus);
            params.n_threads_batch = std::min(params.n_threads_batch, cpus);
            // Grow in small buckets so the next turn can usually keep this context.
            params.n_ctx = std::min(max_context, ((count + reply_limit + 2047) / 2048) * 2048);
            params.n_batch = batch_size;
            ctx.reset(llama_init_from_model(model.get(), params));
            if (!ctx && (params.n_ctx > static_cast<unsigned>(count + reply_limit) || count < batch_size)) {
                // Growth room is optional: a tight machine may still fit the original exact allocation.
                params.n_ctx = count + reply_limit;
                params.n_batch = std::min(count, batch_size);
                ctx.reset(llama_init_from_model(model.get(), params));
            }
            if (!ctx) throw std::runtime_error("Not enough memory to start this model.");
            evaluated.clear();
        }
        int shared = 0;
        auto memory = llama_get_memory(ctx.get());
        if (memory && !next_thread.empty() && next_thread == thread) {
            // Leave one prompt token to compute next-token logits, even on an exact hit.
            const auto limit = std::min(tokens.size() - 1, evaluated.size());
            while (static_cast<size_t>(shared) < limit && evaluated[shared] == tokens[shared]) ++shared;
        }
        if (memory && shared < static_cast<int>(evaluated.size())) {
            // Hybrid/recurrent models can refuse a partial rewind. Never reuse their stale state.
            if (!shared || !llama_memory_seq_rm(memory, 0, shared, -1)) {
                llama_memory_clear(memory, true);
                shared = 0;
            }
        }
        evaluated.resize(shared);
        thread = next_thread;
        return shared;
    }

    void generate(const json &request, const Output &out) {
        const auto started = Clock::now();
        load(request.at("model").get<std::string>(), out);
        std::vector<llama_chat_message> messages;
        for (const auto &row : request.at("messages")) {
            messages.push_back({row.at("role").get_ref<const std::string &>().c_str(), row.at("content").get_ref<const std::string &>().c_str()});
        }
        const auto format = llama_model_chat_template(model.get(), nullptr);
        if (!format) throw std::runtime_error("This GGUF does not include a chat template.");
        const int length = llama_chat_apply_template(format, messages.data(), messages.size(), true, nullptr, 0);
        if (length <= 0) throw std::runtime_error("This model's chat template is not supported by the local worker.");
        std::string prompt(length + 1, '\0');
        llama_chat_apply_template(format, messages.data(), messages.size(), true, prompt.data(), prompt.size());
        prompt.resize(length);
        const auto vocab = llama_model_get_vocab(model.get());
        const int count = -llama_tokenize(vocab, prompt.data(), prompt.size(), nullptr, 0, true, true);
        if (out.framed && request.value("countOnly", false)) {
            out.event({{"done", true}, {"prompt", count}});
            return;
        }
        const int compact_at = request.value("compactAt", 0);
        if (out.framed && compact_at > 0 && count >= compact_at) {
            out.event({{"done", true}, {"compact", true}, {"prompt", count}});
            return;
        }
        if (count < 1 || count + reply_limit > max_context) throw std::runtime_error("Conversation exceeds the model context. Start a new chat or shorten the request.");
        std::vector<llama_token> tokens(count);
        if (llama_tokenize(vocab, prompt.data(), prompt.size(), tokens.data(), count, true, true) != count) throw std::runtime_error("Could not read the prompt.");
        const auto scope = request.contains("thread") && request["thread"].is_string() ? request["thread"].get<std::string>() : "";
        out.phase("reading");
        const int shared = prepare(tokens, scope);
        std::unique_ptr<llama_batch_ext, decltype(&llama_batch_ext_free)> batch(llama_batch_ext_init(ctx.get()), llama_batch_ext_free);
        auto evaluate = [&](const llama_token *input, int size) {
            llama_batch_ext_clear(batch.get());
            for (int i = 0; i < size; ++i) {
                auto index = llama_batch_ext_add_token(batch.get(), 0, input[i]);
                llama_pos pos = static_cast<llama_pos>(evaluated.size()) + i;
                llama_batch_ext_set_pos(batch.get(), index, &pos);
            }
            llama_batch_ext_set_output_logits(batch.get(), size - 1, true);
            if (llama_process(ctx.get(), LLAMA_PROCESS_TYPE_DECODE, batch.get())) throw std::runtime_error("The model could not complete the request.");
            evaluated.insert(evaluated.end(), input, input + size);
        };
        const int chunk = static_cast<int>(llama_n_batch(ctx.get()));
        for (int pos = shared; pos < count; pos += chunk)
            evaluate(tokens.data() + pos, std::min(count - pos, chunk));
        out.phase("generating");
        std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> sampler(llama_sampler_init_greedy(), llama_sampler_free);
        const auto last = prompt.find_last_not_of(" \r\n\t");
        if (last != std::string::npos && last >= 6 && prompt.compare(last - 6, 7, "<think>") == 0) out.piece("<think>", 7);
        int generated = 0;
        auto first = started;
        for (; generated < reply_limit; ++generated) {
            const auto token = llama_sampler_sample(sampler.get(), ctx.get(), -1);
            if (generated == 0) first = Clock::now();
            if (llama_vocab_is_eog(vocab, token)) break;
            char piece[4096];
            const int n = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, true);
            if (n < 0) throw std::runtime_error("Invalid token in this model.");
            out.piece(piece, n);
            evaluate(&token, 1);
        }
        if (out.framed) out.event({{"done", true}, {"prompt", count}, {"cached", shared}, {"tokens", generated},
                                   {"first_ms", std::chrono::duration<double, std::milli>(first - started).count()}});
    }
};

int main(int argc, char **argv) {
    if (argc == 2 && std::string(argv[1]) == "--version") { std::cout << "Abliterato GGUF b13083\n"; return 0; }
    if (argc != 2) return 2;
    const bool worker = std::string(argv[1]) == "--worker";
    if (!worker && std::string(argv[1]) != "--chat") return 2;
    Output out{worker, 0};
    try {
        llama_backend_init();
        {
            Chat chat;
            std::string input;
            do {
                if (worker) { if (!std::getline(std::cin, input)) break; }
                else input.assign(std::istreambuf_iterator<char>(std::cin), {});
                if (input.empty() || input.size() > 256 * 1024) throw std::runtime_error("Message is empty or too long.");
                const auto request = json::parse(input);
                if (worker) out.id = request.at("id").get<int64_t>();
                chat.generate(request, out);
            } while (worker);
        }
        llama_backend_free();
        return 0;
    } catch (const std::exception &e) {
        if (worker) out.event({{"error", e.what()}});
        else std::cerr << e.what() << '\n';
        return 1;
    }
}
