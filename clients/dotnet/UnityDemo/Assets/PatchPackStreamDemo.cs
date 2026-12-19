#nullable enable
using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Threading;
using UnityEngine;

namespace PatchPackDemo
{
    public sealed class PatchPackStreamDemo : MonoBehaviour
    {
        [SerializeField] private string endpoint = "http://127.0.0.1:4317/stream";
        private readonly Dictionary<string, GameObject> _actors = new Dictionary<string, GameObject>();
        private readonly List<string> _removed = new List<string>();
        private readonly HttpClient _http = new HttpClient();
        private CancellationTokenSource? _connection;
        private string _status = "Waiting for a snapshot";
        private int _updates;

        private void Start() => Connect();

        private async void Connect()
        {
            if (_connection != null) return;
            var connection = new CancellationTokenSource();
            _connection = connection;
            _status = "Connecting to " + endpoint;
            try
            {
                await GameStreamClient.RunAsync(_http, new Uri(endpoint), ShowState, connection.Token);
                _status = "Server closed the stream";
            }
            catch (Exception error) when (!connection.IsCancellationRequested)
            {
                _status = error.Message;
            }
            catch (Exception) when (connection.IsCancellationRequested) { }
            finally
            {
                connection.Dispose();
                if (ReferenceEquals(_connection, connection)) _connection = null;
            }
        }

        private void ShowState(object? state, int update)
        {
            var root = (IReadOnlyDictionary<string, object?>)state!;
            var units = (IReadOnlyDictionary<string, object?>)root["units"]!;
            _updates = update;
            _status = "Streaming";
            _removed.Clear();
            foreach (var actor in _actors.Keys)
                if (!units.ContainsKey(actor)) _removed.Add(actor);
            foreach (var actor in _removed)
            {
                Destroy(_actors[actor]);
                _actors.Remove(actor);
            }
            foreach (var entry in units)
            {
                if (!_actors.TryGetValue(entry.Key, out var actor))
                {
                    actor = GameObject.CreatePrimitive(PrimitiveType.Cube);
                    actor.name = entry.Key;
                    actor.transform.SetParent(transform);
                    _actors.Add(entry.Key, actor);
                }
                var unit = (IReadOnlyDictionary<string, object?>)entry.Value!;
                var height = 0.3f + 0.9f * (float)(double)unit["hp"]! / 100f;
                actor.transform.localPosition = new Vector3((float)(double)unit["x"]! - 6.5f, height * 0.5f, (float)(double)unit["y"]! - 2f);
                actor.transform.localScale = new Vector3(0.7f, height, 0.7f);
            }
        }

        private void OnGUI()
        {
            GUI.Box(new Rect(12, 12, 360, 92), "PatchPack stream");
            GUI.Label(new Rect(22, 38, 340, 25), _status + " · " + _updates + " updates · " + _actors.Count + " units");
            if (_connection == null && GUI.Button(new Rect(22, 68, 120, 25), "Reconnect")) Connect();
        }

        private void OnDestroy()
        {
            _connection?.Cancel();
            _http.Dispose();
        }
    }
}
