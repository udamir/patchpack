#nullable enable
using System;
using System.Collections.Generic;

namespace PatchPack
{
    public enum PatchPackError { Malformed, OutOfSync, BadPath, Poisoned, Limit, Unsupported, Reentrant }

    public sealed class PatchPackException : Exception
    {
        public PatchPackError Code { get; }
        internal PatchPackException(PatchPackError code, string message) : base(message) { Code = code; }
    }

    /// <summary>The PatchPack undefined value. A declared or map property with this value is omitted.</summary>
    public sealed class Undefined
    {
        public static readonly Undefined Value = new Undefined();
        private Undefined() { }
    }

    /// <summary>A UTC timestamp in Unix milliseconds. NaN represents an invalid date.</summary>
    public readonly struct WireDate
    {
        public double Milliseconds { get; }
        public WireDate(double milliseconds)
        {
            Milliseconds = Math.Abs(milliseconds) <= 8.64e15 ? Math.Truncate(milliseconds) : double.NaN;
        }
    }

    public enum PatchOperation { Add, Replace, Remove }

    public sealed class Patch
    {
        public PatchOperation Operation { get; }
        public string Path { get; }
        public object? Value { get; }
        public object? OldValue { get; }
        public bool HasOldValue { get; }

        private Patch(PatchOperation operation, string path, object? value, bool hasOldValue, object? oldValue)
        {
            Operation = operation;
            Path = path ?? throw new ArgumentNullException(nameof(path));
            Value = value;
            HasOldValue = hasOldValue && oldValue is not Undefined;
            OldValue = oldValue;
        }

        public static Patch Add(string path, object? value) => new Patch(PatchOperation.Add, path, value, false, null);
        public static Patch Replace(string path, object? value) => new Patch(PatchOperation.Replace, path, value, false, null);
        public static Patch Replace(string path, object? value, object? oldValue) => new Patch(PatchOperation.Replace, path, value, true, oldValue);
        public static Patch Remove(string path) => new Patch(PatchOperation.Remove, path, null, false, null);
        public static Patch Remove(string path, object? oldValue) => new Patch(PatchOperation.Remove, path, null, true, oldValue);
    }

    public sealed class TypeDefinition
    {
        public string Name { get; }
        public IReadOnlyList<string> Fields { get; }
        internal readonly string[] Names;
        internal readonly Dictionary<string, int> Index;

        public TypeDefinition(string name, params string[] fields)
        {
            Wire.CheckKey(name);
            Name = name;
            Names = (string[])fields.Clone();
            Fields = Array.AsReadOnly(Names);
            Index = new Dictionary<string, int>(Names.Length, StringComparer.Ordinal);
            for (var i = 0; i < Names.Length; i++)
            {
                Wire.CheckKey(Names[i]);
                if (!Index.TryAdd(Names[i], i))
                    throw new ArgumentException("Duplicate field in type " + name, nameof(fields));
            }
        }
    }

    public readonly struct ReplicaChange
    {
        public object Container { get; }
        /// <summary>A string property or an integer array index.</summary>
        public object Key { get; }
        internal ReplicaChange(object container, object key) { Container = container; Key = key; }
    }
}
